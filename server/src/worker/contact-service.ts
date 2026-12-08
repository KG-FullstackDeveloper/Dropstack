
import { Hono } from "hono";
import type { WorkerEnvironment } from "./types";

const contactService = new Hono<WorkerEnvironment>();

contactService.post("/", async (c) => {
  try {
    const body = await c.req.json<{
      name?: unknown;
      email?: unknown;
      subject?: unknown;
      message?: unknown;
    }>();

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const subject = typeof body.subject === "string" ? body.subject.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";

    if (!name || !email || !subject || !message) {
      return c.json(
        { success: false, error: "Please complete all required fields." },
        400,
      );
    }

    if (
      name.length > 150 ||
      email.length > 254 ||
      subject.length > 200 ||
      message.length > 5000
    ) {
      return c.json(
        { success: false, error: "One or more fields exceed the allowed length." },
        400,
      );
    }

    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!emailPattern.test(email)) {
      return c.json(
        { success: false, error: "Please enter a valid email address." },
        400,
      );
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    await c.env.DB.prepare(
      `INSERT INTO support_messages
        (id, name, email, subject, message, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'new', ?, ?)`,
    )
      .bind(id, name, email, subject, message, now, now)
      .run();

    return c.json(
      {
        success: true,
        message: "Your message has been submitted successfully.",
        data: {
          id,
          status: "new",
          created_at: now,
        },
      },
      201,
    );
  } catch (error) {
    console.error("Contact message submission failed:", error);

    return c.json(
      {
        success: false,
        error: "Unable to submit your message right now. Please try again.",
      },
      500,
    );
  }
});

export default contactService;
