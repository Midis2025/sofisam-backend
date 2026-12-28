import { getEmailLogoHtml } from '../email-branding';

function escapeHtml(str?: string | null): string {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatExpiryUtc(expiresAt: Date): string {
  return new Date(expiresAt).toUTCString();
}

function wrapAdminAuthEmail(params: {
  eyebrow: string;
  heading: string;
  greeting: string;
  bodyParagraphs: string[];
  ctaLabel?: string;
  ctaUrl?: string;
  expiryText?: string;
  securityNotice: string;
}): string {
  const safeEyebrow = escapeHtml(params.eyebrow);
  const safeHeading = escapeHtml(params.heading);
  const safeGreeting = escapeHtml(params.greeting);
  const safeNotice = escapeHtml(params.securityNotice);

  const paragraphsHtml = params.bodyParagraphs
    .map(
      (p) =>
        `<p style="font-size: 14px; line-height: 1.65; color: #3D3A34; margin: 0 0 16px 0;">${escapeHtml(
          p
        )}</p>`
    )
    .join('');

  const ctaHtml =
    params.ctaLabel && params.ctaUrl
      ? `
      <div style="text-align: center; margin: 28px 0;">
        <a href="${escapeHtml(
          params.ctaUrl
        )}" style="display: inline-block; background-color: #0B0B0D; color: #F2EEE6; font-size: 13px; font-weight: 600; letter-spacing: 0.4px; padding: 13px 28px; border-radius: 8px; text-decoration: none; border: 1px solid #C7A46A;">
          ${escapeHtml(params.ctaLabel)}
        </a>
      </div>
      <p style="font-size: 11px; line-height: 1.5; color: #66625B; margin: 0 0 18px 0; word-break: break-all;">
        If the button above does not open, copy and paste this secure link into your browser:<br />
        <a href="${escapeHtml(params.ctaUrl)}" style="color: #7A5D33; text-decoration: underline;">${escapeHtml(
          params.ctaUrl
        )}</a>
      </p>
    `
      : '';

  const expiryHtml = params.expiryText
    ? `
      <div style="background-color: #FBF9F5; border: 1px solid #DED7CA; border-radius: 8px; padding: 12px 16px; margin-bottom: 18px; font-size: 12px; color: #7A5D33;">
        <strong>Expiration Notice:</strong> ${escapeHtml(params.expiryText)}
      </div>
    `
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeHeading} | SOFISAM</title>
</head>
<body style="margin: 0; padding: 0; background-color: #F6F2EA; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #171717;">
  <div style="padding: 32px 16px;">
    <div style="max-width: 600px; margin: 0 auto; background-color: #FFFFFF; border-radius: 12px; border: 1px solid #DED7CA; overflow: hidden; box-shadow: 0 6px 20px rgba(40,30,15,0.05);">
      <div style="background-color: #0B0B0D; padding: 24px 32px; border-bottom: 3px solid #C7A46A;">
        ${getEmailLogoHtml({ width: 136, height: 34 })}
        <p style="color: #C7A46A; font-size: 11px; text-transform: uppercase; letter-spacing: 2px; margin: 10px 0 0 0; font-weight: 600;">
          ${safeEyebrow}
        </p>
      </div>
      <div style="padding: 32px;">
        <h1 style="font-size: 20px; margin: 0 0 14px 0; color: #171717; font-weight: 700;">${safeHeading}</h1>
        <p style="font-size: 14px; font-weight: 600; color: #171717; margin: 0 0 14px 0;">${safeGreeting}</p>
        ${paragraphsHtml}
        ${ctaHtml}
        ${expiryHtml}
        <div style="border-top: 1px solid #EAE4D9; padding-top: 16px; margin-top: 20px; font-size: 12px; line-height: 1.55; color: #66625B;">
          <strong style="color: #9A3F2C;">Security Notice:</strong> ${safeNotice}
        </div>
      </div>
      <div style="background-color: #FBF9F5; border-top: 1px solid #DED7CA; padding: 16px 32px; font-size: 11px; color: #847E75; text-align: center;">
        SOFISAM FZCO &bull; Enterprise Administration Portal &bull; Automated Security Dispatch
      </div>
    </div>
  </div>
</body>
</html>`;
}

export interface AdminInvitationEmailData {
  recipient: string;
  invitedByName: string;
  activationUrl: string;
  expiresAt: Date;
  isResend?: boolean;
}

export function renderAdminInvitationEmailHtml(data: AdminInvitationEmailData): string {
  const heading = data.isResend
    ? 'Reminder: Complete Your SOFISAM Admin Activation'
    : 'You Are Invited to SOFISAM Administration Portal';

  const intro = data.isResend
    ? `${data.invitedByName} has resent your single-use administrator invitation for the SOFISAM Enterprise Management Portal. Any earlier invitation link has been superseded.`
    : `${data.invitedByName} has invited you to join the SOFISAM Enterprise Management Portal as an Administrator.`;

  return wrapAdminAuthEmail({
    eyebrow: data.isResend ? 'Administrator Invitation Reminder' : 'Administrator Onboarding',
    heading,
    greeting: `Invitation for ${data.recipient}`,
    bodyParagraphs: [
      intro,
      'Use the secure activation link below to enter your full name and set your personal password. No temporary password is sent by email.',
    ],
    ctaLabel: 'Activate Administrator Account',
    ctaUrl: data.activationUrl,
    expiryText: `This single-use activation link expires on ${formatExpiryUtc(data.expiresAt)}.`,
    securityNotice:
      'Do not forward this email or share the activation link. If you were not expecting an invitation from SOFISAM, please disregard this message.',
  });
}

export function renderAdminInvitationEmailText(data: AdminInvitationEmailData): string {
  const title = data.isResend
    ? 'SOFISAM Administration Portal — Invitation Reminder'
    : 'SOFISAM Administration Portal — Administrator Invitation';

  return [
    title,
    '',
    `Invited email: ${data.recipient}`,
    `Invited by: ${data.invitedByName}`,
    '',
    data.isResend
      ? 'Your single-use administrator invitation has been resent. Any previous link is no longer valid.'
      : 'You have been invited to join the SOFISAM Enterprise Management Portal as an Administrator.',
    '',
    `Activate your account here: ${data.activationUrl}`,
    `Expires: ${formatExpiryUtc(data.expiresAt)}`,
    '',
    'Security Notice: This link is single-use. Do not share or forward it. If you did not expect this invitation, ignore this email.',
  ].join('\n');
}

export interface PasswordResetEmailData {
  recipient: string;
  recipientName: string;
  resetUrl: string;
  expiresAt: Date;
}

export function renderPasswordResetEmailHtml(data: PasswordResetEmailData): string {
  return wrapAdminAuthEmail({
    eyebrow: 'Password Recovery',
    heading: 'Reset Your SOFISAM Admin Password',
    greeting: `Hello ${data.recipientName || 'Administrator'},`,
    bodyParagraphs: [
      'We received a request to reset the password for your SOFISAM Enterprise Management Portal account.',
      'Click the button below to choose a new password. Completing this reset will immediately sign out all active sessions.',
    ],
    ctaLabel: 'Reset Password',
    ctaUrl: data.resetUrl,
    expiryText: `This single-use recovery link expires on ${formatExpiryUtc(data.expiresAt)}.`,
    securityNotice:
      'If you did not request a password reset, you can safely ignore this email. Your existing password and active sessions remain unchanged unless this link is used.',
  });
}

export function renderPasswordResetEmailText(data: PasswordResetEmailData): string {
  return [
    'SOFISAM Administration Portal — Password Reset',
    '',
    `Hello ${data.recipientName || 'Administrator'},`,
    '',
    'We received a request to reset your administrator password.',
    `Reset your password here: ${data.resetUrl}`,
    `Expires: ${formatExpiryUtc(data.expiresAt)}`,
    '',
    'Security Notice: Completing this reset invalidates all active sessions. If you did not request this, ignore this email.',
  ].join('\n');
}

export interface PasswordChangedEmailData {
  recipient: string;
  recipientName: string;
  changedAt: Date;
}

export function renderPasswordChangedEmailHtml(data: PasswordChangedEmailData): string {
  return wrapAdminAuthEmail({
    eyebrow: 'Security Confirmation',
    heading: 'Your SOFISAM Admin Password Was Changed',
    greeting: `Hello ${data.recipientName || 'Administrator'},`,
    bodyParagraphs: [
      `The password for your SOFISAM administrator account (${data.recipient}) was successfully reset on ${formatExpiryUtc(
        data.changedAt
      )}.`,
      'All previously active sessions have been revoked. Please sign in with your new password.',
    ],
    securityNotice:
      'If you did not authorize this password change, contact your SOFISAM Super Administrator immediately.',
  });
}

export function renderPasswordChangedEmailText(data: PasswordChangedEmailData): string {
  return [
    'SOFISAM Administration Portal — Password Changed Confirmation',
    '',
    `Hello ${data.recipientName || 'Administrator'},`,
    '',
    `Your administrator password (${data.recipient}) was changed on ${formatExpiryUtc(data.changedAt)}.`,
    'All prior sessions have been invalidated.',
    '',
    'Security Notice: If you did not authorize this change, contact your Super Administrator immediately.',
  ].join('\n');
}
