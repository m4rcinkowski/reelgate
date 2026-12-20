import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { api } from './api';

type AnyOptions = Parameters<typeof startAuthentication>[0]['optionsJSON'];
type AnyRegistrationOptions = Parameters<typeof startRegistration>[0]['optionsJSON'];

export async function createParentPasskey(setupCode: string): Promise<void> {
  const options = await api<AnyRegistrationOptions>('/api/auth/setup/options', {
    method: 'POST',
    body: { setupCode },
  });
  const attestation = await startRegistration({ optionsJSON: options });
  await api('/api/auth/setup/verify', {
    method: 'POST',
    body: { response: attestation },
  });
}

export async function signInWithPasskey(): Promise<void> {
  const options = await api<AnyOptions>('/api/auth/login/options', { method: 'POST' });
  const assertion = await startAuthentication({ optionsJSON: options });
  await api('/api/auth/login/verify', {
    method: 'POST',
    body: { response: assertion },
  });
}

export async function confirmParentPasskey(): Promise<void> {
  const options = await api<AnyOptions>('/api/parent/confirm/options', { method: 'POST' });
  const assertion = await startAuthentication({ optionsJSON: options });
  await api('/api/parent/confirm/verify', {
    method: 'POST',
    body: { response: assertion },
  });
}

export async function addParentPasskey(): Promise<void> {
  await confirmParentPasskey();
  const options = await api<AnyRegistrationOptions>('/api/auth/add-passkey/options', { method: 'POST' });
  const attestation = await startRegistration({ optionsJSON: options });
  await api('/api/auth/add-passkey/verify', {
    method: 'POST',
    body: { response: attestation },
  });
}
