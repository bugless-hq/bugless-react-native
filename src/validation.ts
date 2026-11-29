export const maxDescriptionLength = 2500;
export const maxEmailLength = 191;
export const maxFileBytes = 10 * 1024 * 1024;

export function isValidReportEmail(value: string): boolean {
  const email = value.trim();
  return email.length === 0 || (
    email.length <= maxEmailLength &&
    /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)
  );
}

export function isLocalFeedbackFileURI(uri: string, platform: string): boolean {
  return /^file:\/\/\//.test(uri) || (platform === 'android' && /^content:\/\/[^/]/.test(uri));
}
