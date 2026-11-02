import { waitUntil } from "@vercel/functions";

// Server-side only: syncs newly registered users into GoHighLevel (GHL).
// The API key never leaves the server and is never logged.
const GHL_API_BASE = "https://services.leadconnectorhq.com";
const GHL_API_VERSION = "2021-07-28";
const REQUEST_TIMEOUT_MS = 10_000;

export const GHL_REGISTRATION_TAGS = ["signup", "membership - grantfind pro [Free]"];

type RegisteredUser = {
  id: number;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  phone?: string | null;
};

async function ghlRequest(path: string, body: unknown) {
  const apiKey = process.env.GHL_API_KEY!;
  const response = await fetch(`${GHL_API_BASE}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Version: GHL_API_VERSION,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data = await response.json().catch(() => null);
  return { status: response.status, ok: response.ok, data };
}

// Creates the contact, or updates it if GHL already has one for this email,
// then adds the registration tags. Adding tags through the tags endpoint keeps
// any tags the contact already has.
export async function syncRegisteredUserToGhl(user: RegisteredUser): Promise<void> {
  const locationId = process.env.GHL_LOCATION_ID;
  if (!process.env.GHL_API_KEY || !locationId) {
    console.warn("[ghl] GHL_API_KEY or GHL_LOCATION_ID not set; skipping contact sync");
    return;
  }

  const contact: Record<string, string> = { locationId, email: user.email, source: "GrantFind registration" };
  if (user.firstName) contact.firstName = user.firstName;
  if (user.lastName) contact.lastName = user.lastName;
  const phone = user.phone?.trim();

  let upsert = await ghlRequest("/contacts/upsert", phone ? { ...contact, phone } : contact);
  if (!upsert.ok && phone && (upsert.status === 400 || upsert.status === 422)) {
    // A phone number GHL can't parse shouldn't stop the contact being created.
    upsert = await ghlRequest("/contacts/upsert", contact);
  }
  const contactId = upsert.data?.contact?.id;
  if (!upsert.ok || !contactId) {
    throw new Error(`GHL contact upsert failed (status ${upsert.status}) for user ${user.id}`);
  }

  const tagged = await ghlRequest(`/contacts/${contactId}/tags`, { tags: GHL_REGISTRATION_TAGS });
  if (!tagged.ok) {
    throw new Error(`GHL tagging failed (status ${tagged.status}) for user ${user.id}`);
  }
  console.log(`[ghl] contact ${upsert.data?.new ? "created" : "updated"} and tagged for user ${user.id}`);
}

// Runs the sync after the registration response, without delaying or failing it.
// waitUntil keeps the Vercel function alive until the sync finishes.
export function syncRegisteredUserToGhlInBackground(user: RegisteredUser) {
  const task = syncRegisteredUserToGhl(user).catch((error) => {
    console.error("[ghl] registration sync failed:", error instanceof Error ? error.message : error);
  });
  waitUntil(task);
}
