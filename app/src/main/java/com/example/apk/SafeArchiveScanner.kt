package com.example.apk

import com.example.core.common.AppError
import com.example.core.common.AppResult
import com.example.core.security.SafePathValidator
import com.example.core.security.SecurityLimits
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.util.zip.ZipEntry
import java.util.zip.ZipException
import java.util.zip.ZipInputStream

/**
 * Result of streaming a ZIP archive with path safety, entry-count, size, and zip-bomb enforcement.
 */
data class ScannedArchiveReport(
    val entryCount: Int,
    val totalUncompressedBytes: Long,
    val entryNames: List<String>,
    val duplicateEntryNames: Set<String>,
    val warnings: List<ImportWarning>,
)

/**
 * Streaming ZIP archive scanner enforcing all Part 03 resource and security caps:
 * - Verifies ZIP local header signature (PK\x03\x04) and EOCD signature (PK\x05\x06)
 * - Rejects empty or corrupt ZIP streams
 * - Rejects unsupported compression methods (only STORED and DEFLATED are valid for Android APKs)
 * - Rejects path traversal, absolute paths, backslashes, control chars, excessive depth/length
 * - Enforces max entry count, max single entry size, max total decompressed size, and max compression ratio
 * - Supports cooperative coroutine cancellation without buffering entire archives in memory
 */
object SafeArchiveScanner {

    private val ZIP_LOCAL_HEADER_MAGIC = byteArrayOf(0x50, 0x4B, 0x03, 0x04)
    private const val EOCD_SIGNATURE = 0x06054b50
    private const val STREAM_BUFFER_SIZE = 16 * 1024

    fun hasZipMagic(file: File): AppResult<Boolean> {
        if (!file.exists() || !file.isFile) {
            return AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Staged source file is no longer accessible.",
                    technicalDetail = "staged_file_missing",
                ),
            )
        }
        val length = file.length()
        if (length == 0L) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Selected file is empty (0 bytes).",
                    technicalDetail = "empty_file",
                ),
            )
        }
        if (length < 4L) {
            return AppResult.Success(false)
        }
        return try {
            val header = ByteArray(4)
            FileInputStream(file).use { input ->
                val read = input.read(header)
                if (read < 4) return AppResult.Success(false)
            }
            AppResult.Success(header.contentEquals(ZIP_LOCAL_HEADER_MAGIC))
        } catch (io: IOException) {
            AppResult.Failure(
                AppError.StorageUnavailable(
                    userMessage = "Failed to inspect file signature.",
                    technicalDetail = io.javaClass.simpleName,
                    cause = io,
                ),
            )
        }
    }

    /**
     * Verifies the ZIP End of Central Directory (EOCD) record exists within the last 66 KB
     * so truncated or trailing-corrupt ZIP files are reliably caught.
     */
    fun hasValidEndOfCentralDirectory(file: File): Boolean {
        val length = file.length()
        if (length < 22L) return false
        val scanWindow = length.coerceAtMost(65_557L).toInt()
        val tail = ByteArray(scanWindow)
        return try {
            RandomAccessFile(file, "r").use { raf ->
                raf.seek(length - scanWindow)
                raf.readFully(tail)
            }
            for (i in scanWindow - 22 downTo 0) {
                val sig = (tail[i].toInt() and 0xFF) or
                    ((tail[i + 1].toInt() and 0xFF) shl 8) or
                    ((tail[i + 2].toInt() and 0xFF) shl 16) or
                    ((tail[i + 3].toInt() and 0xFF) shl 24)
                if (sig == EOCD_SIGNATURE) return true
            }
            false
        } catch (_: IOException) {
            false
        }
    }

    /**
     * Streams every entry in [archiveFile], validating paths against [sandboxRoot] and enforcing
     * [limits]. Invokes [onEntryStream] for each non-directory entry so callers can selectively
     * inspect or extract specific entries in a single streaming pass.
     */
    suspend fun scanArchive(
        archiveFile: File,
        sandboxRoot: File,
        limits: SecurityLimits,
        onEntryStream: suspend (entryName: String, stream: InputStream) -> AppResult<Unit> = { _, stream ->
            drainStream(stream)
            AppResult.Success(Unit)
        },
    ): AppResult<ScannedArchiveReport> {
        val magicResult = hasZipMagic(archiveFile)
        if (magicResult is AppResult.Failure) return magicResult
        if (!(magicResult as AppResult.Success).value) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "File signature does not match a valid ZIP/APK archive.",
                    technicalDetail = "missing_zip_local_header_magic",
                ),
            )
        }
        if (!hasValidEndOfCentralDirectory(archiveFile)) {
            return AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Archive is corrupt or truncated (missing ZIP central directory).",
                    technicalDetail = "missing_zip_eocd",
                ),
            )
        }

        val seenEntries = HashSet<String>()
        val duplicateEntries = LinkedHashSet<String>()
        val orderedEntries = ArrayList<String>()
        val warnings = ArrayList<ImportWarning>()

        var entryCount = 0
        var totalUncompressedBytes = 0L

        return try {
            val countingRawStream = CountingInputStream(BufferedInputStream(FileInputStream(archiveFile), STREAM_BUFFER_SIZE))
            ZipInputStream(countingRawStream).use { zis ->
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val entryStartCompressedOffset = countingRawStream.bytesRead
                    val entry = zis.nextEntry ?: break

                    entryCount++
                    val budgetCheck = limits.validateExtractionBudget(entryCount, totalUncompressedBytes)
                    if (budgetCheck is AppResult.Failure) return budgetCheck

                    val rawName = entry.name
                    val normalizedForValidation = rawName.trimEnd('/')
                    if (normalizedForValidation.isNotEmpty()) {
                        val pathCheck = SafePathValidator.resolveSafeChild(
                            rootDirectory = sandboxRoot,
                            untrustedRelativePath = normalizedForValidation,
                            limits = limits,
                        )
                        if (pathCheck is AppResult.Failure) {
                            return AppResult.Failure(
                                AppError.InvalidInput(
                                    userMessage = "Archive rejected due to unsafe entry path (possible ZIP path traversal).",
                                    technicalDetail = "unsafe_entry_path:${pathCheck.error.technicalDetail}",
                                ),
                            )
                        }
                    }

                    // Validate compression method: Android APKs only support STORED (0) and DEFLATED (8)
                    val method = entry.method
                    if (method != -1 && method != ZipEntry.STORED && method != ZipEntry.DEFLATED) {
                        return AppResult.Failure(
                            AppError.UnsupportedFile(
                                userMessage = "Archive uses an unsupported ZIP compression method ($method).",
                                technicalDetail = "unsupported_zip_method=$method",
                            ),
                        )
                    }

                    if (!seenEntries.add(rawName)) {
                        duplicateEntries.add(rawName)
                    }
                    orderedEntries.add(rawName)

                    // Check declared sizes early if present
                    if (entry.size > 0L) {
                        val declaredSingle = limits.validateSingleEntrySize(entry.size)
                        if (declaredSingle is AppResult.Failure) return declaredSingle
                        val declaredTotal = limits.validateExtractionBudget(
                            entryCount,
                            totalUncompressedBytes + entry.size,
                        )
                        if (declaredTotal is AppResult.Failure) return declaredTotal
                        if (entry.compressedSize >= 0L) {
                            val declaredRatio = limits.validateCompressionRatio(entry.compressedSize, entry.size)
                            if (declaredRatio is AppResult.Failure) return declaredRatio
                        }
                    }

                    if (!entry.isDirectory) {
                        var entryBytesRead = 0L
                        val boundedStream = object : InputStream() {
                            override fun read(): Int {
                                val single = ByteArray(1)
                                val count = read(single, 0, 1)
                                return if (count == -1) -1 else (single[0].toInt() and 0xFF)
                            }

                            override fun read(b: ByteArray, off: Int, len: Int): Int {
                                val n = zis.read(b, off, len)
                                if (n > 0) {
                                    entryBytesRead += n
                                    totalUncompressedBytes += n
                                    val singleCheck = limits.validateSingleEntrySize(entryBytesRead)
                                    if (singleCheck is AppResult.Failure) {
                                        throw ResourceLimitAbortException(singleCheck.error)
                                    }
                                    val totalCheck = limits.validateExtractionBudget(entryCount, totalUncompressedBytes)
                                    if (totalCheck is AppResult.Failure) {
                                        throw ResourceLimitAbortException(totalCheck.error)
                                    }
                                    val compressedDelta = (countingRawStream.bytesRead - entryStartCompressedOffset)
                                        .coerceAtLeast(if (entry.compressedSize > 0L) entry.compressedSize else 0L)
                                    val ratioCheck = limits.validateCompressionRatio(
                                        compressedBytes = compressedDelta,
                                        uncompressedBytes = entryBytesRead,
                                    )
                                    if (ratioCheck is AppResult.Failure) {
                                        throw ResourceLimitAbortException(ratioCheck.error)
                                    }
                                }
                                return n
                            }
                        }

                        val callbackResult = onEntryStream(rawName, boundedStream)
                        if (callbackResult is AppResult.Failure) return callbackResult

                        // Ensure the entire entry stream is verified for CRC/truncation and true decompressed size
                        drainStream(boundedStream)
                        currentCoroutineContext().ensureActive()

                        val finalCompressed = if (entry.compressedSize > 0L) {
                            entry.compressedSize
                        } else {
                            (countingRawStream.bytesRead - entryStartCompressedOffset).coerceAtLeast(1L)
                        }
                        val finalRatio = limits.validateCompressionRatio(finalCompressed, entryBytesRead)
                        if (finalRatio is AppResult.Failure) return finalRatio
                    }

                    zis.closeEntry()
                }
            }

            if (entryCount == 0) {
                return AppResult.Failure(
                    AppError.InvalidInput(
                        userMessage = "Archive contains no readable ZIP entries.",
                        technicalDetail = "zero_zip_entries",
                    ),
                )
            }

            if (duplicateEntries.isNotEmpty()) {
                warnings.add(
                    ImportWarning(
                        code = "DUPLICATE_ARCHIVE_PATHS",
                        title = "Duplicate archive entries detected",
                        detail = "The archive contains ${duplicateEntries.size} repeated entry path(s), which can indicate unusual packaging or tampering.",
                    ),
                )
            }

            AppResult.Success(
                ScannedArchiveReport(
                    entryCount = entryCount,
                    totalUncompressedBytes = totalUncompressedBytes,
                    entryNames = orderedEntries,
                    duplicateEntryNames = duplicateEntries,
                    warnings = warnings,
                ),
            )
        } catch (abort: ResourceLimitAbortException) {
            AppResult.Failure(abort.appError)
        } catch (zipEx: ZipException) {
            AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Archive is corrupt or uses an unsupported ZIP structure.",
                    technicalDetail = zipEx.message ?: zipEx.javaClass.simpleName,
                    cause = zipEx,
                ),
            )
        } catch (eof: EOFException) {
            AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Archive ended unexpectedly and appears truncated or corrupt.",
                    technicalDetail = eof.javaClass.simpleName,
                    cause = eof,
                ),
            )
        } catch (io: IOException) {
            AppResult.Failure(
                AppError.InvalidInput(
                    userMessage = "Archive could not be read cleanly as a valid ZIP container.",
                    technicalDetail = io.javaClass.simpleName,
                    cause = io,
                ),
            )
        }
    }

    fun readBoundedBytes(stream: InputStream, maxBytes: Int): ByteArray? {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        var total = 0
        while (true) {
            val read = stream.read(buffer)
            if (read == -1) break
            total += read
            if (total > maxBytes) {
                return null
            }
            output.write(buffer, 0, read)
        }
        return output.toByteArray()
    }

    private fun drainStream(stream: InputStream) {
        val buffer = ByteArray(STREAM_BUFFER_SIZE)
        while (stream.read(buffer) != -1) {
            // Drain to verify CRC & actual decompressed byte count
        }
    }

    private class CountingInputStream(input: InputStream) : FilterInputStream(input) {
        var bytesRead: Long = 0L
            private set

        override fun read(): Int {
            val v = super.read()
            if (v != -1) bytesRead++
            return v
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            val n = super.read(b, off, len)
            if (n > 0) bytesRead += n
            return n
        }
    }

    private class ResourceLimitAbortException(val appError: AppError) : IOException(appError.userMessage)
}
