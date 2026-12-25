import net from "node:net";
import tls from "node:tls";

export interface SendEmailOtpResult {
  sent: boolean;
  provider: "resend" | "smtp" | "dev_mock";
  devOtp?: string;
  error?: string;
}

export function normalizeEmail(raw: string): string {
  return String(raw || "").trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}

function otpSubject(purpose: string): string {
  return purpose === "reset_password"
    ? "Your The Fashion Xpress password reset OTP"
    : "Your The Fashion Xpress login OTP";
}

function otpText(otp: string, purpose: string): string {
  const what = purpose === "reset_password" ? "password reset" : "login";
  return `Your The Fashion Xpress ${what} OTP is ${otp}. It expires in 5 minutes. Do not share this code with anyone.`;
}

function otpHtml(otp: string, purpose: string): string {
  const what = purpose === "reset_password" ? "password reset" : "login";
  return `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px">
  <h2 style="color:#0d3b29">The Fashion Xpress</h2>
  <p>Your ${what} OTP is:</p>
  <p style="font-size:32px;font-weight:bold;letter-spacing:8px;color:#0d3b29">${otp}</p>
  <p>It expires in 5 minutes. Do not share this code with anyone.</p>
</div>`;
}

async function sendViaResend(
  to: string,
  otp: string,
  purpose: string,
): Promise<SendEmailOtpResult> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM || process.env.SMTP_FROM;
  if (!apiKey) return { sent: false, provider: "resend", error: "not configured" };
  if (!from) {
    return {
      sent: false,
      provider: "resend",
      error: "Email OTP sender is not configured (set EMAIL_FROM).",
    };
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: otpSubject(purpose),
        text: otpText(otp, purpose),
        html: otpHtml(otp, purpose),
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      console.error("[Email OTP] Resend error:", res.status, text);
      return {
        sent: false,
        provider: "resend",
        error: `Email provider rejected message (${res.status})`,
      };
    }
    return { sent: true, provider: "resend" };
  } catch (err: any) {
    console.error("[Email OTP] Resend request failed:", err?.message || err);
    return { sent: false, provider: "resend", error: err?.message || "Failed to reach email provider" };
  }
}

// Minimal SMTP client (AUTH LOGIN, STARTTLS on 587, implicit TLS on 465)
// so no extra dependency/lockfile change is needed.
function smtpSend(opts: {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const secure = opts.port === 465 || process.env.SMTP_SECURE === "true";
    let socket: net.Socket | tls.TLSSocket = secure
      ? tls.connect({ host: opts.host, port: opts.port, servername: opts.host })
      : net.connect({ host: opts.host, port: opts.port });
    const fromAddr = (opts.from.match(/<([^>]+)>/)?.[1] || opts.from).trim();
    const boundary = `fx-${Date.now()}`;
    const message = [
      `From: ${opts.from}`,
      `To: ${opts.to}`,
      `Subject: ${opts.subject}`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      "",
      opts.text,
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      "",
      opts.html,
      `--${boundary}--`,
      ".",
    ].join("\r\n");

    let buffer = "";
    const replies: string[] = [];
    const waiters: Array<(line: string) => void> = [];
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* ignore */ }
      reject(err);
    };
    const attach = (sock: net.Socket | tls.TLSSocket) => {
      sock.setTimeout(15000);
      sock.on("timeout", () => fail(new Error("SMTP connection timed out")));
      sock.on("error", fail);
      sock.on("data", (chunk: Buffer) => {
        buffer += chunk.toString();
        const lines = buffer.split("\r\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (!/^\d{3}[ -]/.test(line) || line[3] === "-") continue;
          const waiter = waiters.shift();
          if (waiter) waiter(line);
          else replies.push(line);
        }
      });
    };
    attach(socket);

    const readReply = (): Promise<string> =>
      new Promise((res) => {
        const queued = replies.shift();
        if (queued) res(queued);
        else waiters.push(res);
      });
    const command = async (line: string): Promise<void> => {
      socket.write(line + "\r\n");
      const reply = await readReply();
      const code = Number(reply.slice(0, 3));
      if (code >= 400) throw new Error(`SMTP error ${code}: ${reply.slice(4)}`);
    };

    (async () => {
      await readReply(); // greeting
      await command("EHLO thefashionxpress.com");
      if (!secure && opts.port === 587) {
        await command("STARTTLS");
        const plain = socket as net.Socket;
        plain.removeAllListeners("data");
        plain.removeAllListeners("timeout");
        plain.removeAllListeners("error");
        await new Promise<void>((res, rej) => {
          const upgraded = tls.connect(
            { socket: plain, servername: opts.host },
            () => { socket = upgraded; attach(upgraded); res(); },
          );
          upgraded.on("error", rej);
        });
        await command("EHLO thefashionxpress.com");
      }
      await command("AUTH LOGIN");
      await command(Buffer.from(opts.user).toString("base64"));
      await command(Buffer.from(opts.pass).toString("base64"));
      await command(`MAIL FROM:<${fromAddr}>`);
      await command(`RCPT TO:<${opts.to}>`);
      await command("DATA");
      await command(message);
      await command("QUIT").catch(() => undefined);
      if (!settled) {
        settled = true;
        try { socket.end(); } catch { /* ignore */ }
        resolve();
      }
    })().catch(fail);
  });
}

async function sendViaSmtp(
  to: string,
  otp: string,
  purpose: string,
): Promise<SendEmailOtpResult> {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.SMTP_FROM || process.env.EMAIL_FROM || user;
  if (!host || !user || !pass || !from) {
    return { sent: false, provider: "smtp", error: "not configured" };
  }
  const port = Number(process.env.SMTP_PORT || 587);
  try {
    await smtpSend({
      host,
      port,
      user,
      pass,
      from,
      to,
      subject: otpSubject(purpose),
      text: otpText(otp, purpose),
      html: otpHtml(otp, purpose),
    });
    return { sent: true, provider: "smtp" };
  } catch (err: any) {
    console.error("[Email OTP] SMTP failed:", err?.message || err);
    return { sent: false, provider: "smtp", error: err?.message || "SMTP send failed" };
  }
}

export async function sendEmailOtp(
  rawEmail: string,
  otp: string,
  purpose: "login" | "reset_password" = "login",
): Promise<SendEmailOtpResult> {
  const email = normalizeEmail(rawEmail);
  const isProd = process.env.NODE_ENV === "production";

  if (process.env.RESEND_API_KEY) return sendViaResend(email, otp, purpose);
  if (process.env.SMTP_HOST) return sendViaSmtp(email, otp, purpose);

  console.log(`[EMAIL OTP — LOCAL DEV MODE] To: ${email} Purpose: ${purpose} OTP: ${otp}`);
  if (isProd) {
    return {
      sent: false,
      provider: "dev_mock",
      error:
        "Email OTP is not configured on the server. Set RESEND_API_KEY + EMAIL_FROM, or SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS/SMTP_FROM in Vercel (Preview + Production).",
    };
  }
  return { sent: true, provider: "dev_mock", devOtp: otp };
}
