import { Capacitor } from '@capacitor/core';
import { browserProvider } from './browserProvider';
import { capacitorAndroidProvider } from './capacitorAndroidProvider';
import type { NativeCapabilityHandshake, ReaNativeProvider } from './providerContracts';

export * from './providerContracts';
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
