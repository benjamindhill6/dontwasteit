// Create or update an organization. Geocodes the address once on save (OpenStreetMap Nominatim, free).
// Platform admins can do everything; a pantry contact can edit only their own pantry's profile.
import { getCaller, handle, json } from "../_shared/auth.ts";

type Geo = { lat: number; lng: number };

// US Census geocoder first (free, no key, built for US street addresses)...
async function census(street: string, city: string, state: string, zip: string): Promise<Geo | null> {
  const q = new URLSearchParams({ street, city, state, zip, benchmark: "Public_AR_Current", format: "json" });
  const r = await fetch(`https://geocoding.geo.census.gov/geocoder/locations/address?${q}`);
  const m = (await r.json())?.result?.addressMatches?.[0];
  return m ? { lat: m.coordinates.y, lng: m.coordinates.x } : null;
}

// ...then OpenStreetMap as a fallback.
async function nominatim(street: string, city: string, state: string, zip: string): Promise<Geo | null> {
  const q = new URLSearchParams({ street, city, state, postalcode: zip, country: "us", format: "json", limit: "1" });
  const r = await fetch(`https://nominatim.openstreetmap.org/search?${q}`, {
    headers: { "User-Agent": "dont-waste-it-pantry-network/1.0" },
  });
  const rows = await r.json();
  return rows.length ? { lat: parseFloat(rows[0].lat), lng: parseFloat(rows[0].lon) } : null;
}

async function geocode(street: string, city: string, state: string, zip: string): Promise<Geo | null> {
  for (const f of [census, nominatim]) {
    try {
      const g = await f(street, city, state, zip);
      if (g) return g;
    } catch (e) {
      console.error("geocoder failed", e);
    }
  }
  return null;
}

Deno.serve(handle(async (req) => {
  const caller = await getCaller(req);
  if (caller instanceof Response) return caller;

  const b = await req.json();
  const isNew = !b.id;
  if (isNew && !caller.is_platform_admin) return json({ error: "Only admins can add organizations" }, 403);
  if (!isNew && !caller.is_platform_admin) {
    // Pantry and restaurant/store contacts can edit their own organization's info.
    if (caller.org_id !== b.id || !caller.org_type) return json({ error: "Not allowed" }, 403);
  }

  for (const k of ["name", "street", "city", "state", "zip"]) {
    if (!b[k] || !String(b[k]).trim()) return json({ error: `${k} is required` }, 400);
  }
  // Only an admin picks the type. Everyone else keeps their organization's current type, so a
  // restaurant/store can't turn itself into a pantry (and gain Offers and claiming).
  const type = caller.is_platform_admin ? (b.type ?? "pantry") : caller.org_type;
  const delivery = b.delivery_miles === "" || b.delivery_miles == null ? null : Number(b.delivery_miles);
  const pickup = b.pickup_miles === "" || b.pickup_miles == null ? null : Number(b.pickup_miles);
  if (type === "pantry" && (delivery == null || pickup == null || delivery < 0 || pickup < 0)) {
    return json({ error: "Delivery and pickup distances are required for pantries" }, 400);
  }

  // Pantries need the legal name and EIN of the charity that receives food, for donors' tax records.
  // Accept 123456789 or 12-3456789 and store 12-3456789.
  let legalName: string | null = null;
  let ein: string | null = null;
  if (type === "pantry") {
    legalName = String(b.legal_name ?? "").trim();
    const digits = String(b.ein ?? "").replace(/[^0-9]/g, "");
    if (!legalName) return json({ error: "Legal name is required for pantries" }, 400);
    if (digits.length !== 9) return json({ error: "EIN must be 9 digits, like 12-3456789" }, 400);
    ein = `${digits.slice(0, 2)}-${digits.slice(2)}`;
  }

  const geo = await geocode(b.street, b.city, b.state, b.zip);
  if (!geo) return json({ error: "We couldn't find that address. Check the street, city, state and ZIP." }, 422);

  const row: Record<string, unknown> = {
    name: b.name.trim(), street: b.street.trim(), city: b.city.trim(), state: b.state.trim(), zip: b.zip.trim(),
    lat: geo.lat, lng: geo.lng, delivery_miles: delivery, pickup_miles: pickup,
  };
  if (type === "pantry") {
    row.is_philabundance = !!b.is_philabundance;
    row.is_share = !!b.is_share;
    row.legal_name = legalName;
    row.ein = ein;
  }
  if (caller.is_platform_admin) {
    row.type = type;
    if (b.active !== undefined) row.active = !!b.active;
  }

  const q = isNew
    ? caller.admin.from("organizations").insert(row).select().single()
    : caller.admin.from("organizations").update(row).eq("id", b.id).select().single();
  const { data, error } = await q;
  if (error) return json({ error: error.message }, 400);
  return json({ organization: data });
}));
