import nodemailer from 'nodemailer';
import path from 'path';

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export class EmailDeliveryError extends Error {
  constructor(message: string, readonly originalError?: unknown) {
    super(message);
    this.name = 'EmailDeliveryError';
  }
}

const createTransporter = () => {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM;
  const port = Number(process.env.SMTP_PORT || 587);

  if (!host || host === 'smtp.example.com' || !user || user === 'smtp-username' ||
      !pass || pass === 'smtp-password' || !from || from === 'noreply@yourdomain.com' ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new EmailDeliveryError('SMTP is not configured. Set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and SMTP_FROM.');
  }

  return {
    transporter: nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      auth: { user, pass },
    }),
    from,
  };
};

export const sendVerificationEmail = async (email: string, name: string, verificationUrl: string) => {
  const { transporter, from } = createTransporter();
  const safeName = escapeHtml(name);

  try {
    await transporter.sendMail({
      from,
      to: email,
      subject: 'Verify your customer account',
      text: `Hello ${name},\n\nVerify your email address to activate your customer account:\n${verificationUrl}\n\nThis link expires in 24 hours.`,
      html: `<p>Hello ${safeName},</p><p>Verify your email address to activate your customer account:</p><p><a href="${verificationUrl}">Verify email address</a></p><p>This link expires in 24 hours.</p>`,
    });
  } catch (error) {
    throw new EmailDeliveryError('The verification email could not be sent.', error);
  }
};

export const sendPasswordResetEmail = async (email: string, name: string, resetUrl: string) => {
  const { transporter, from } = createTransporter();
  const safeName = escapeHtml(name);

  try {
    await transporter.sendMail({
      from,
      to: email,
      subject: 'Reset your Kirana Store password',
      text: `Hello ${name},\n\nYou requested to reset your password. Open this link to set a new password:\n${resetUrl}\n\nThis link expires in 1 hour. If you did not request this, please ignore this email.`,
      html: `<p>Hello ${safeName},</p><p>You requested to reset your password. Click the link below to set a new password:</p><p><a href="${resetUrl}">Reset my password</a></p><p>This link expires in 1 hour. If you did not request this, please ignore this email.</p>`,
    });
  } catch (error) {
    throw new EmailDeliveryError('The password reset email could not be sent.', error);
  }
};

export const sendBusinessVerificationEmail = async (details: {
  ownerName: string;
  businessId: string;
  businessName: string;
  businessEmail: string;
  businessPhone: string;
  businessLocation: string;
  document: Express.Multer.File;
}) => {
  const reviewerEmail = process.env.BUSINESS_VERIFICATION_EMAIL;
  if (!reviewerEmail || reviewerEmail === 'reviewer@example.com') {
    throw new EmailDeliveryError(
      'Business verification email is not configured. Set BUSINESS_VERIFICATION_EMAIL to the external reviewer address.',
    );
  }

  const { transporter, from } = createTransporter();

  try {
    await transporter.sendMail({
      from,
      to: reviewerEmail,
      subject: `Business verification submission: ${details.businessName}`,
      text: [
        'A new business verification document was submitted.',
        `Owner: ${details.ownerName}`,
        `Business ID: ${details.businessId}`,
        `Business: ${details.businessName}`,
        `Business email: ${details.businessEmail}`,
        `Phone: ${details.businessPhone}`,
        `Location: ${details.businessLocation}`,
        'The owner can sign in while the business verification is pending.',
      ].join('\n'),
      attachments: [{
        filename: path.basename(details.document.originalname.replace(/\\/g, '/')),
        content: details.document.buffer,
        contentType: details.document.mimetype,
      }],
    });
  } catch (error) {
    throw new EmailDeliveryError('The business verification document could not be emailed to the reviewer.', error);
  }
};
