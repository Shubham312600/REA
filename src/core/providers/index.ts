import { Capacitor } from '@capacitor/core';
import { browserProvider } from './browserProvider';
import { capacitorAndroidProvider } from './capacitorAndroidProvider';
import type {
  CapabilityHealth,
  NativeCapabilityHandshake,
  PluginHealthRegistrySnapshot,
  ReaNativePluginId,
  ReaNativeProvider,
} from './providerContracts';

export * from './providerContracts';
export * from './pluginHealth';
export * from './previewCapabilities';
export { browserProvider } from './browserProvider';
export { capacitorAndroidProvider } from './capacitorAndroidProvider';

export function getActiveNativeProvider(): ReaNativeProvider {
  try {
    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
      return capacitorAndroidProvider;
    }
  } catch {
    // Non-Capacitor runtime (Node test runner / standard browser)
  }
  return browserProvider;
}

export function performNativeCapabilityHandshake(
  timeoutMs = 4000,
): Promise<NativeCapabilityHandshake> {
  return getActiveNativeProvider().handshake(timeoutMs);
}

export function performAllPluginHealthChecks(
  timeoutMs = 3000,
): Promise<PluginHealthRegistrySnapshot> {
  return getActiveNativeProvider().checkAllPluginHealth(timeoutMs);
}

export function performSinglePluginHealthCheck(
  pluginId: ReaNativePluginId,
  timeoutMs = 3000,
): Promise<CapabilityHealth> {
  return getActiveNativeProvider().checkPluginHealth(pluginId, timeoutMs);
}
