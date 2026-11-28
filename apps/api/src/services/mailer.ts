import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import { emailOutbox } from "../db/schema.js";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(msg: EmailMessage): Promise<void>;
}

/**
 * Development mailer: stores messages in the email_outbox table (viewable at /dev/outbox).
 * In production swap this for an SES/Postmark implementation of the same interface.
 */
export function createOutboxMailer(db: Db, log?: FastifyBaseLogger): Mailer {
  return {
    async send(msg) {
      await db.insert(emailOutbox).values(msg);
      log?.info({ to: msg.to, subject: msg.subject }, "email written to dev outbox");
    },
  };
}
