import {NativeModules, Platform} from 'react-native';
import {isLocalFeedbackFileURI, isValidReportEmail, maxDescriptionLength, maxFileBytes} from './validation';

const ingestionURL = 'https://zerobugs-api-production.up.railway.app/api/reports';
const requestTimeoutMs = 60_000;
const maxFieldBytes = 5 * 1024 * 1024;
const maxReportBytes = 20 * 1024 * 1024;
const multipartFramingReserve = 64 * 1024;

/** A report category recognized by Bugless. Defaults to a bug. */
export type FeedbackType = 'bug' | 'suggestion' | 'question';

/** A file the host app has permission to read and has selected for this submission. */
export interface FeedbackFile<MimeType extends string> {
  /** A local file:// URI or, on Android, a readable content:// URI. */
  uri: string;
  /** Filename presented with the upload, including the extension. */
  name: string;
  /** MIME type sent with the multipart file. */
  type: MimeType;
  /** Actual file length in bytes as reported by the picker or file API. */
  sizeBytes: number;
}

/** Fields included in a user-triggered feedback submission. */
export interface FeedbackReport {
  /** User-written feedback, up to 2,500 characters. */
  description: string;
  /** Feedback category. Defaults to 'bug'. */
  type?: FeedbackType;
  /** Optional contact address. Blank values are omitted. */
  email?: string;
  /** Optional host app version, up to 50 characters. */
  appVersion?: string;
  /** Optional custom attributes. Include only values appropriate to share with the project. */
  userAttributes?: Readonly<Record<string, string>>;
  /** Up to ten user-approved images. The server checks each image signature. */
  screenshots?: readonly FeedbackFile<'image/png' | 'image/jpeg' | 'image/heic' | 'image/heif'>[];
  /** Up to ten user-approved text or JSON files. Remove credentials and sensitive data before supplying files. */
  attachments?: readonly FeedbackFile<'text/plain' | 'application/json'>[];
}

/** Receipt returned after Bugless accepts feedback. */
export interface FeedbackReceipt {
  /** The report ID as a string, preserving its full precision. */
  reportId: string;
}

/** Stable categories for configuration, validation, transport, and server errors. */
export type ReportSubmissionErrorCode =
  | 'invalid_configuration'
  | 'unsupported_platform'
  | 'invalid_request'
  | 'network_error'
  | 'timeout'
  | 'invalid_response'
  | 'request_rejected'
  | 'project_key_invalid'
  | 'tenant_suspended'
  | 'payload_too_large'
  | 'unsupported_file_type'
  | 'rate_limited'
  | 'report_quota_exceeded'
  | 'storage_quota_exceeded'
  | 'internal_error';

const serverMessages = {
  invalid_request: 'Review the feedback fields and try again.',
  project_key_invalid: 'Ask the app team to check the Bugless SDK token.',
  tenant_suspended: 'Feedback is unavailable. Contact the app team.',
  payload_too_large: 'The feedback is too large. Reduce the number or size of files and try again.',
  unsupported_file_type: 'Remove the unsupported file or convert it to a supported format.',
  rate_limited: 'Too many feedback attempts. Wait before trying again.',
  report_quota_exceeded: 'The project has reached its report limit. Contact the app team.',
  storage_quota_exceeded: 'The project has reached its storage limit. Contact the app team.',
  internal_error: 'Bugless could not process the feedback. Try again later.',
} as const;

/** Sanitized submission failure. Its message is suitable for a feedback form. */
export class ReportSubmissionError extends Error {
  /** Creates a feedback error with a stable category and optional HTTP status. */
  constructor(
    /** Machine-readable failure category. */
    public readonly code: ReportSubmissionErrorCode,
    /** Human-readable description of the failure. */
    message: string,
    /** HTTP status when a response was received. */
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'ReportSubmissionError';
  }
}

/** A feedback client configured for a single Bugless project. */
export interface BuglessClient {
  /** Sends once. Reuse a lowercase submission UUID only for unchanged retries within seven days.
   * Rejects with ReportSubmissionError if delivery cannot be confirmed. */
  submitReport(report: FeedbackReport, submissionKey?: string): Promise<FeedbackReceipt>;
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

/** Creates a submission UUID using the host's Web Crypto or the linked native module. */
export async function newSubmissionKey(): Promise<string> {
  try {
    const host = globalThis as {crypto?: {randomUUID?: () => string}};
    const key = host.crypto?.randomUUID?.() ?? await NativeModules?.BuglessTriggers?.newSubmissionKey();
    if (typeof key === 'string' && uuid.test(key)) return key;
  } catch {
    // Avoid passing a native bridge exception to the reporting UI.
  }
  throw new ReportSubmissionError('invalid_configuration', 'Rebuild the app with the Bugless native module.');
}

/** Creates a feedback client using the project's SDK token. */
export function createBuglessClient(sdkToken: string): BuglessClient {
  const token = typeof sdkToken === 'string' ? sdkToken.trim() : '';
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new ReportSubmissionError('invalid_configuration', 'A valid Bugless SDK token is required.');
  }

  return {
    async submitReport(report, submissionKey) {
      let body: FormData;
      try {
        body = buildReportForm(report);
      } catch (error) {
        if (error instanceof ReportSubmissionError) throw error;
        throw new ReportSubmissionError('invalid_request', serverMessages.invalid_request);
      }
      const key = submissionKey ?? await newSubmissionKey();
      if (typeof key !== 'string' || !uuid.test(key)) {
        throw new ReportSubmissionError('invalid_request', 'Use a valid submission key.');
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
      try {
        const response = await fetch(ingestionURL, {
          method: 'POST',
          headers: {'X-ZeroBugs-Project-Key': token, 'Idempotency-Key': key, Accept: 'application/json'},
          credentials: 'omit',
          body,
          signal: controller.signal,
        });

        const payload: {code?: unknown; reportId?: unknown} | null =
          await response.json().catch(() => null);

        if (controller.signal.aborted) {
          throw timeoutError();
        }
        if (!response.ok) {
          throw serverError(response.status, payload?.code);
        }
        const reportId = payload?.reportId;
        if (response.status !== 201 || typeof reportId !== 'string' || !/^[1-9][0-9]{0,18}$/.test(reportId)
          || (reportId.length === 19 && reportId > '9223372036854775807')) {
          throw new ReportSubmissionError(
            'invalid_response',
            'Bugless returned an unexpected reply. The feedback may have been received.',
            response.status,
          );
        }
        return {reportId};
      } catch (error) {
        if (error instanceof ReportSubmissionError) throw error;
        if (controller.signal.aborted) throw timeoutError();
        throw new ReportSubmissionError(
          'network_error',
          'Delivery could not be confirmed. Check your connection before trying again.',
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function buildReportForm(report: FeedbackReport): FormData {
  const platform = Platform.OS;
  if (platform !== 'ios' && platform !== 'android') {
    throw new ReportSubmissionError('unsupported_platform', 'Feedback requires iOS or Android.');
  }

  const description = report.description.trim();
  if (description.length === 0 || description.length > maxDescriptionLength) {
    throw new ReportSubmissionError('invalid_request', 'Enter feedback between 1 and 2,500 characters.');
  }

  const email = report.email?.trim();
  if (email && !isValidReportEmail(email)) {
    throw new ReportSubmissionError('invalid_request', 'Enter a valid email address or leave it blank.');
  }

  const appVersion = report.appVersion?.trim();
  if (appVersion && appVersion.length > 50) {
    throw new ReportSubmissionError('invalid_request', 'Enter an app version of 50 characters or fewer.');
  }

  const type = report.type ?? 'bug';
  if (type !== 'bug' && type !== 'suggestion' && type !== 'question') {
    throw new ReportSubmissionError('invalid_request', 'Choose a bug, suggestion, or question.');
  }

  const body = new FormData();
  body.append('description', description);
  body.append('platform', platform);
  body.append('report_type', type);
  if (email) body.append('user_email', email);
  if (appVersion) body.append('app_version', appVersion);
  const attributes = report.userAttributes && Object.keys(report.userAttributes).length > 0
    ? JSON.stringify(report.userAttributes)
    : '';
  if (attributes.length * 3 >= maxFieldBytes) {
    throw new ReportSubmissionError('payload_too_large', 'Reduce the size of the feedback attributes.');
  }
  if (attributes) body.append('user_attributes', attributes);

  const screenshotBytes = appendFiles(body, 'screenshots', report.screenshots ?? [], [
    'image/png',
    'image/jpeg',
    'image/heic',
    'image/heif',
  ]);
  const attachmentBytes = appendFiles(body, 'attachments', report.attachments ?? [], ['text/plain', 'application/json']);
  // Each UTF-16 code unit takes at most three UTF-8 bytes. Reserve space for native multipart framing.
  const textBytes = 3 * (description.length + (email?.length ?? 0) + (appVersion?.length ?? 0) + attributes.length);
  if (screenshotBytes + attachmentBytes + textBytes + multipartFramingReserve > maxReportBytes) {
    throw new ReportSubmissionError('payload_too_large', serverMessages.payload_too_large);
  }
  return body;
}

function appendFiles(
  body: FormData,
  field: 'screenshots' | 'attachments',
  files: readonly FeedbackFile<string>[],
  types: readonly string[],
): number {
  if (files.length > 10) {
    throw new ReportSubmissionError(
      'payload_too_large',
      'Include at most 10 screenshots and 10 attachments.',
    );
  }

  let totalBytes = 0;
  for (const {uri, name, type, sizeBytes} of files) {
    // Native FormData reads these URIs during upload. Keep this limited to local files.
    const isLocal = isLocalFeedbackFileURI(uri, Platform.OS);
    if (!isLocal || !name.trim() || name.length > 255 || /[\u0000-\u001f\u007f]/.test(name)) {
      throw new ReportSubmissionError('invalid_request', 'Select a readable local file with a valid filename.');
    }
    if (!types.includes(type)) {
      throw new ReportSubmissionError('unsupported_file_type', serverMessages.unsupported_file_type);
    }
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
      throw new ReportSubmissionError('invalid_request', 'Provide the selected file size in bytes.');
    }
    if (sizeBytes >= maxFileBytes) {
      throw new ReportSubmissionError('payload_too_large', 'Keep each file under 10 MiB.');
    }
    totalBytes += sizeBytes;
    body.append(field, {uri, name, type});
  }
  return totalBytes;
}

function serverError(status: number, code: unknown): ReportSubmissionError {
  if (typeof code === 'string' && Object.hasOwn(serverMessages, code)) {
    const knownCode = code as keyof typeof serverMessages;
    return new ReportSubmissionError(knownCode, serverMessages[knownCode], status);
  }

  switch (status) {
    case 400:
      return new ReportSubmissionError('invalid_request', serverMessages.invalid_request, status);
    case 401:
    case 403:
      return new ReportSubmissionError('project_key_invalid', serverMessages.project_key_invalid, status);
    case 413:
      return new ReportSubmissionError('payload_too_large', serverMessages.payload_too_large, status);
    case 415:
      return new ReportSubmissionError('unsupported_file_type', serverMessages.unsupported_file_type, status);
    case 429:
      return new ReportSubmissionError('rate_limited', serverMessages.rate_limited, status);
    default:
      return status >= 500
        ? new ReportSubmissionError('internal_error', serverMessages.internal_error, status)
        : new ReportSubmissionError('request_rejected', 'Bugless rejected the feedback. Contact the app team.', status);
  }
}

function timeoutError(): ReportSubmissionError {
  return new ReportSubmissionError('timeout', 'Delivery could not be confirmed before the request timed out.');
}
