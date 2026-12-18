import type { BookingContext, Tempahan } from "./bot.ts";

// Appointment requests go to the clinic system Fatih (fatihclinic.app): POST /webhooks/chatbot/appointments.
// Fatih matches the patient by their WhatsApp number, saves a "requested" appointment and emails the staff
// and the doctor in charge. Staff confirm the day and time in Fatih.

/** What Fatih did with a request. "error": Fatih could not be reached or refused it. */
export type BookingStatus = "requested" | "already_waiting" | "staff_followup" | "duplicate" | "invalid" | "error";

const TIME_ZONE = "Asia/Kuala_Lumpur";

export interface FatihOptions {
  /** e.g. https://fatihclinic.app */
  baseUrl: string;
  token: string;
  branchId: number;
}

/** Sends a confirmed request to Fatih. Never throws: a failure comes back as "error" or "invalid". */
export function fatihBooker({ baseUrl, token, branchId }: FatihOptions) {
  const url = `${baseUrl.replace(/\/+$/, "")}/webhooks/chatbot/appointments`;
  return async (from: string, messageId: string, t: Tempahan): Promise<BookingStatus> => {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          message_id: messageId, phone: from, branch_id: branchId, date: t.tarikh,
          time: t.masa, name: t.nama, reason: t.sebab, doctor: t.doktor,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status === 422) return "invalid";
      if (!response.ok) {
        console.error(`Fatih booking failed (${response.status})`);
        return "error";
      }
      const body = (await response.json()) as { status?: unknown };
      const known: BookingStatus[] = ["requested", "already_waiting", "staff_followup", "duplicate"];
      return known.includes(body.status as BookingStatus) ? (body.status as BookingStatus) : "error";
    } catch (error) {
      console.error(`Fatih booking failed: ${error instanceof Error ? error.message : error}`);
      return "error";
    }
  };
}

/** Today in Malaysia, in words and as YYYY-MM-DD, for the bot to turn "Isnin depan" into a date. */
export function bookingContext(now: Date = new Date()): BookingContext {
  const words = new Intl.DateTimeFormat("ms-MY", { timeZone: TIME_ZONE, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now);
  return { today: `${words} (${isoDate(now)})` };
}

/** YYYY-MM-DD in Malaysia. */
export function isoDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** "2026-12-21" → "Isnin, 21 Disember 2026". */
export function dayLabel(tarikh: string): string {
  const [y, m, d] = tarikh.split("-").map(Number);
  return new Intl.DateTimeFormat("ms-MY", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" })
    .format(new Date(Date.UTC(y!, m! - 1, d!)));
}

/** The date must be from tomorrow, in Malaysia, and within a year (Fatih checks the same). */
export function validBookingDate(tarikh: string, now: Date = new Date()): boolean {
  const [y, m, d] = tarikh.split("-").map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!));
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== tarikh) return false; // e.g. 30 February
  const today = isoDate(now);
  const yearAhead = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  return tarikh > today && tarikh < yearAhead;
}

const CLINIC_CONTACT = "WhatsApp atau telefon Klinik Teratai di 012-600 9784";

/** The message the patient gets once the request has gone to the clinic (or not). */
export function bookingReply(status: BookingStatus, t: Tempahan): string {
  const when = `${dayLabel(t.tarikh)}${t.masa ? `, waktu ${t.masa}` : ""}`;
  switch (status) {
    case "requested":
    case "duplicate":
      return `Terima kasih. Permintaan temujanji anda untuk ${when} sudah dihantar kepada staf Klinik Teratai. ` +
        "Temujanji belum disahkan: staf akan semak slot dan memaklumkan anda.";
    case "staff_followup":
      return `Terima kasih. Permintaan anda untuk ${when} sudah dihantar kepada staf Klinik Teratai. ` +
        "Staf akan menghubungi anda di nombor ini untuk mendaftar dan mengesahkan temujanji.";
    case "already_waiting":
      return "Anda sudah ada satu permintaan temujanji yang sedang menunggu pengesahan staf. " +
        `Untuk menukar tarikh, sila ${CLINIC_CONTACT}.`;
    case "invalid":
      return "Maaf, tarikh itu tidak boleh ditempah melalui chat. Tarikh mesti dari esok hingga setahun lagi. " +
        "Sila beri tarikh lain.";
    case "error":
      return `Maaf, sistem tempahan tidak dapat dihubungi sekarang. Sila ${CLINIC_CONTACT}, ` +
        "atau tempah di https://klinikalfatihjohor.com/booking.html";
  }
}

/** Fatih's news about a WhatsApp request: staff confirmed ("booked") or declined it. */
export interface AppointmentUpdate {
  appointmentId: number;
  status: "booked" | "declined";
  /** WhatsApp number, digits only. */
  phone: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM or null */
  time: string | null;
  branch: string | null;
  branchPhone: string | null;
}

/** Reads Fatih's update body, or null when it is not one. */
export function readAppointmentUpdate(body: unknown): AppointmentUpdate | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return null;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  if (b.status !== "booked" && b.status !== "declined") return null;
  if (typeof b.appointment_id !== "number" || typeof b.phone !== "string" || !/^\d{7,15}$/.test(b.phone)) return null;
  if (typeof b.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(b.date)) return null;
  const time = typeof b.time === "string" && /^\d{2}:\d{2}$/.test(b.time) ? b.time : null;
  return { appointmentId: b.appointment_id, status: b.status, phone: b.phone, date: b.date, time, branch: text(b.branch), branchPhone: text(b.branch_phone) };
}

/** The WhatsApp message for an update, and a short form for the approved template's second field. */
export function appointmentUpdateText(u: AppointmentUpdate): { text: string; short: string } {
  const when = `${dayLabel(u.date)}${u.time ? `, jam ${u.time}` : ""}`;
  const branch = u.branch ?? "klinik";
  const call = u.branchPhone ? ` di ${u.branchPhone}` : "";
  if (u.status === "booked") {
    return {
      text: `Temujanji anda di ${branch} sudah disahkan: ${when}. Jika tidak dapat hadir, sila maklumkan klinik${call}.`,
      short: `temujanji disahkan pada ${when}`,
    };
  }
  return {
    text: `Maaf, ${branch} tidak dapat memenuhi permintaan temujanji anda untuk ${dayLabel(u.date)}. ` +
      `Balas mesej ini untuk memilih tarikh lain, atau hubungi klinik${call}.`,
    short: `tarikh ${dayLabel(u.date)} tidak dapat dipenuhi, sila pilih tarikh lain`,
  };
}
