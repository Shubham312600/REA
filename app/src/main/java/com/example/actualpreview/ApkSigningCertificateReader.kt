package com.example.actualpreview

import java.io.ByteArrayInputStream
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.Locale
import java.util.zip.ZipFile

/**
 * Extracts X.509 signing certificate SHA-256 digests directly from an APK file without installing
 * or executing it. Supports APK Signature Scheme v1 (META-INF .RSA, .DSA, or .EC) and APK Signing
 * Block v2/v3 ("APK Sig Block 42") binary parsing.
 */
object ApkSigningCertificateReader {

    private const val APK_SIG_BLOCK_MAGIC_LOW = 0x20676953204b5041L // "APK Sig " little-endian
    private const val APK_SIG_BLOCK_MAGIC_HIGH = 0x3234206b636f6c42L // "Block 42" little-endian
    private const val APK_SIGNATURE_SCHEME_V2_ID = 0x7109871a
    private const val APK_SIGNATURE_SCHEME_V3_ID = 0xf05368c0.toInt()
    private const val APK_SIGNATURE_SCHEME_V31_ID = 0x1b93ad61
    private const val ZIP_EOCD_MIN_SIZE = 22
    private const val ZIP_EOCD_SIGNATURE = 0x06054b50
    private const val MAX_SIGNING_BLOCK_BYTES = 16L * 1024L * 1024L

    fun readFirstSigningCertSha256(apkFile: File): String? {
        if (!apkFile.exists() || !apkFile.isFile) return null
        return readV2OrV3CertificateSha256(apkFile)
            ?: readV1CertificateSha256(apkFile)
    }

    fun formatSha256ColonHex(encodedBytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(encodedBytes)
        return digest.joinToString(":") { b -> "%02X".format(Locale.US, b.toInt() and 0xFF) }
    }

    private fun readV1CertificateSha256(apkFile: File): String? = runCatching {
        ZipFile(apkFile).use { zip ->
            val certEntries = zip.entries().asSequence()
                .filter { entry ->
                    val upper = entry.name.uppercase(Locale.US)
                    upper.startsWith("META-INF/") &&
                        (upper.endsWith(".RSA") || upper.endsWith(".DSA") || upper.endsWith(".EC")) &&
                        !entry.isDirectory
                }
                .toList()
            val factory = CertificateFactory.getInstance("X.509")
            for (entry in certEntries) {
                zip.getInputStream(entry).use { input ->
                    val certs = runCatching { factory.generateCertificates(input) }.getOrNull()
                    val first = certs?.firstOrNull() as? X509Certificate
                    if (first != null) {
                        return@use formatSha256ColonHex(first.encoded)
                    }
                }
            }
            null
        }
    }.getOrNull()

    private fun readV2OrV3CertificateSha256(apkFile: File): String? = runCatching {
        RandomAccessFile(apkFile, "r").use { raf ->
            val fileLength = raf.length()
            if (fileLength < ZIP_EOCD_MIN_SIZE) return@use null

            val eocdOffset = findZipEocdOffset(raf, fileLength) ?: return@use null
            raf.seek(eocdOffset + 16L)
            val cdOffsetBytes = ByteArray(4)
            raf.readFully(cdOffsetBytes)
            val centralDirOffset = ByteBuffer.wrap(cdOffsetBytes)
                .order(ByteOrder.LITTLE_ENDIAN)
                .int
                .toLong() and 0xFFFFFFFFL

            if (centralDirOffset < 32L || centralDirOffset > eocdOffset) return@use null

            // APK Signing Block footer: [uint64 sizeOfBlock] [16-byte magic "APK Sig Block 42"] immediately before Central Dir
            raf.seek(centralDirOffset - 24L)
            val footer = ByteArray(24)
            raf.readFully(footer)
            val footerBuf = ByteBuffer.wrap(footer).order(ByteOrder.LITTLE_ENDIAN)
            val blockSizeInFooter = footerBuf.long
            val magicLow = footerBuf.long
            val magicHigh = footerBuf.long
            if (magicLow != APK_SIG_BLOCK_MAGIC_LOW || magicHigh != APK_SIG_BLOCK_MAGIC_HIGH) {
                return@use null
            }
            if (blockSizeInFooter < 24L || blockSizeInFooter > MAX_SIGNING_BLOCK_BYTES) return@use null

            val totalBlockSize = blockSizeInFooter + 8L
            val blockStartOffset = centralDirOffset - totalBlockSize
            if (blockStartOffset < 0L) return@use null

            raf.seek(blockStartOffset)
            val blockBytes = ByteArray(totalBlockSize.toInt())
            raf.readFully(blockBytes)
            val buf = ByteBuffer.wrap(blockBytes).order(ByteOrder.LITTLE_ENDIAN)
            val blockSizeInHeader = buf.long
            if (blockSizeInHeader != blockSizeInFooter) return@use null

            val pairsEndLimit = blockBytes.size - 24
            while (buf.position() + 12 <= pairsEndLimit) {
                val pairLenLong = buf.long
                if (pairLenLong < 4L || pairLenLong > pairsEndLimit - buf.position()) break
                val pairLen = pairLenLong.toInt()
                val pairId = buf.int
                val valueLen = pairLen - 4
                val valueBytes = ByteArray(valueLen)
                buf.get(valueBytes)
                if (pairId == APK_SIGNATURE_SCHEME_V2_ID ||
                    pairId == APK_SIGNATURE_SCHEME_V3_ID ||
                    pairId == APK_SIGNATURE_SCHEME_V31_ID
                ) {
                    parseFirstCertFromV2V3Block(valueBytes)?.let { return@use it }
                }
            }
            null
        }
    }.getOrNull()

    private fun parseFirstCertFromV2V3Block(valueBytes: ByteArray): String? = runCatching {
        val buf = ByteBuffer.wrap(valueBytes).order(ByteOrder.LITTLE_ENDIAN)
        val signers = readLengthPrefixedSlice(buf) ?: return@runCatching null
        val firstSigner = readLengthPrefixedSlice(signers) ?: return@runCatching null
        val signedData = readLengthPrefixedSlice(firstSigner) ?: return@runCatching null
        // signedData layout: [digests LP], [certificates LP], ...
        readLengthPrefixedSlice(signedData) ?: return@runCatching null // skip digests
        val certs = readLengthPrefixedSlice(signedData) ?: return@runCatching null
        val firstCert = readLengthPrefixedSlice(certs) ?: return@runCatching null
        val certBytes = ByteArray(firstCert.remaining())
        firstCert.get(certBytes)
        val factory = CertificateFactory.getInstance("X.509")
        val cert = runCatching {
            factory.generateCertificate(ByteArrayInputStream(certBytes)) as? X509Certificate
        }.getOrNull()
        if (cert != null) {
            formatSha256ColonHex(cert.encoded)
        } else {
            formatSha256ColonHex(certBytes)
        }
    }.getOrNull()

    private fun readLengthPrefixedSlice(buf: ByteBuffer): ByteBuffer? {
        if (buf.remaining() < 4) return null
        val len = buf.int
        if (len < 0 || len > buf.remaining()) return null
        val slice = buf.slice().order(ByteOrder.LITTLE_ENDIAN)
        slice.limit(len)
        buf.position(buf.position() + len)
        return slice
    }

    private fun findZipEocdOffset(raf: RandomAccessFile, fileLength: Long): Long? {
        val maxSearchWindow = minOf(fileLength, 65_557L).toInt()
        val startOffset = fileLength - maxSearchWindow
        raf.seek(startOffset)
        val tail = ByteArray(maxSearchWindow)
        raf.readFully(tail)
        for (i in (tail.size - ZIP_EOCD_MIN_SIZE) downTo 0) {
            if (tail[i] == 0x50.toByte() &&
                tail[i + 1] == 0x4b.toByte() &&
                tail[i + 2] == 0x05.toByte() &&
                tail[i + 3] == 0x06.toByte()
            ) {
                val commentLen = (tail[i + 20].toInt() and 0xFF) or
                    ((tail[i + 21].toInt() and 0xFF) shl 8)
                val expectedEnd = i + ZIP_EOCD_MIN_SIZE + commentLen
                if (expectedEnd == tail.size) {
                    val sig = ByteBuffer.wrap(tail, i, 4).order(ByteOrder.LITTLE_ENDIAN).int
                    if (sig == ZIP_EOCD_SIGNATURE) {
                        return startOffset + i
                    }
                }
            }
        }
        return null
    }
}
