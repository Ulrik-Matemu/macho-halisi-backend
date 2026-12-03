import "dotenv/config";
import { env } from "../src/config/env.js";
import { getMailer } from "../src/lib/mailer.js";

/**
 * Checks the enquiry-alert email setup without touching the database:
 * verifies the SMTP connection and login, then sends one clearly labelled
 * test message to ENQUIRY_NOTIFY_TO (same From/To as real alerts).
 *
 * Run with: npx tsx scripts/verify-email.ts
 */
async function main() {
  const mailer = getMailer();
  if (!mailer) {
    console.error("❌ EMAIL_FOR_ENQUIRIES / EMAIL_PASSWORD_FOR_ENQUIRIES are not set — email is disabled.");
    process.exit(1);
  }

  await mailer.verify();
  console.log(`✅ SMTP connection + login OK (${env.EMAIL_SMTP_HOST}:${env.EMAIL_SMTP_PORT})`);

  await mailer.sendMail({
    from: `"Macho Halisi enquiries" <${env.EMAIL_FOR_ENQUIRIES}>`,
    to: env.ENQUIRY_NOTIFY_TO,
    subject: "TEST — Macho Halisi enquiry alert email check",
    text: "This is a test message from scripts/verify-email.ts. If you received it, new-enquiry alerts will reach this inbox. No guest enquiry was created.",
  });
  console.log(`✅ Test email sent to: ${env.ENQUIRY_NOTIFY_TO.join(", ")}`);
}

main().catch((err) => {
  console.error("❌ Email check failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
