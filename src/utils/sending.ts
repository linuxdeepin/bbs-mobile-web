import { onScopeDispose, ref } from 'vue';

export function useSending(onError: (error: unknown) => void) {
  const sending = ref(false);
  const verifying = ref(false);
  let activeVerification: { valid: boolean } | undefined;
  const cancelVerification = () => {
    if (activeVerification) activeVerification.valid = false;
  };
  onScopeDispose(cancelVerification);

  const send = async (request: () => Promise<void>) => {
    if (sending.value) return;
    sending.value = true;
    try {
      await request();
    } catch (error) {
      onError(error);
    } finally {
      sending.value = false;
    }
  };

  const verifyAndSend = async (
    verify: (onVerified: (code: string) => void, onEnd: (error?: unknown) => void) => Promise<void>,
    request: (code: string) => Promise<void>,
  ) => {
    if (sending.value || verifying.value) return;
    const attempt = { valid: true };
    activeVerification = attempt;
    verifying.value = true;
    const end = (error?: unknown) => {
      if (activeVerification !== attempt) return;
      activeVerification = undefined;
      verifying.value = false;
      if (error && attempt.valid) onError(error);
    };
    try {
      await verify(code => {
        if (activeVerification !== attempt) return;
        end();
        if (attempt.valid) return send(() => request(code));
      }, end);
    } catch (error) {
      end(error);
    }
  };
  return { verifying, sending, send, verifyAndSend, cancelVerification };
}
