type CaptureEnvironment = Pick<Window, "isSecureContext"> & {
  navigator: { mediaDevices?: Partial<Pick<MediaDevices, "getUserMedia">> };
};

export function canDictate(env: CaptureEnvironment = window): boolean {
  return env.isSecureContext && Boolean(env.navigator.mediaDevices?.getUserMedia);
}
