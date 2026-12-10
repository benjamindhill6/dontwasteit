// Invite or deactivate a contact. Admins manage anyone; a pantry/business contact manages their own org's contacts.
// Platform admins can also create accounts directly and set or reset anyone's password.
import { getCaller, handle, json } from "../_shared/auth.ts";

Deno.serve(handle(async (req) => {
  const caller = await getCaller(req);
  if (caller instanceof Response) return caller;
  const b = await req.json();
  const { admin } = caller;

  const allowedOrg = (orgId: string) => caller.is_platform_admin || caller.org_id === orgId;

  if (b.action === "invite") {
    if (!b.org_id || !allowedOrg(b.org_id)) return json({ error: "Not allowed" }, 403);
    const email = String(b.email ?? "").trim().toLowerCase();
    if (!email || !b.name || !String(b.name).trim()) return json({ error: "Name and email are required" }, 400);

    const { data: inv, error } = await admin.auth.admin.inviteUserByEmail(email, {
      redirectTo: b.redirect_to ?? undefined,
    });
    if (error || !inv.user) return json({ error: error?.message ?? "Could not send invite" }, 400);

    const { error: pe } = await admin.from("people").upsert({
      id: inv.user.id, org_id: b.org_id, email, name: String(b.name).trim(), phone: b.phone ?? null, active: true,
    });
    if (pe) return json({ error: pe.message }, 400);
    return json({ ok: true });
  }

  // Platform admin creates the account directly, with a password they hand over. No email is sent.
  if (b.action === "create") {
    if (!caller.is_platform_admin) return json({ error: "Only platform admins can create accounts" }, 403);
    if (!b.org_id) return json({ error: "Choose an organization" }, 400);
    const email = String(b.email ?? "").trim().toLowerCase();
    const password = String(b.password ?? "");
    if (!email || !b.name || !String(b.name).trim()) return json({ error: "Name and email are required" }, 400);
    if (password.length < 8) return json({ error: "Password must be at least 8 characters" }, 400);

    const { data: created, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !created.user) return json({ error: error?.message ?? "Could not create account" }, 400);

    const { error: pe } = await admin.from("people").upsert({
      id: created.user.id, org_id: b.org_id, email, name: String(b.name).trim(), phone: b.phone ?? null, active: true,
    });
    if (pe) {
      await admin.auth.admin.deleteUser(created.user.id); // don't leave a login with no profile
      return json({ error: pe.message }, 400);
    }
    return json({ ok: true });
  }

  if (b.action === "deactivate" || b.action === "reactivate") {
    const { data: target } = await admin.from("people").select("id, org_id, is_platform_admin").eq("id", b.person_id).single();
    if (!target || !target.org_id || !allowedOrg(target.org_id)) return json({ error: "Not allowed" }, 403);
    if (target.id === caller.id) return json({ error: "You can't deactivate yourself" }, 400);
    const on = b.action === "reactivate";
    // Banning removes the login and stops sessions; notifications check people.active.
    const { error } = await admin.auth.admin.updateUserById(target.id, { ban_duration: on ? "none" : "876000h" });
    if (error) return json({ error: error.message }, 400);
    await admin.from("people").update({ active: on }).eq("id", target.id);
    return json({ ok: true });
  }

  // Platform admin helps someone who is locked out: set a password for them, email them a reset link,
  // or get a one-time reset link to pass along by text (works even when email can't be delivered).
  if (b.action === "set_password" || b.action === "reset_email" || b.action === "reset_link") {
    if (!caller.is_platform_admin) return json({ error: "Only platform admins can reset passwords" }, 403);
    const { data: target } = await admin.from("people").select("id, email, active").eq("id", b.person_id).single();
    if (!target) return json({ error: "Person not found" }, 404);
    if (!target.active) return json({ error: "Reactivate this person first" }, 400);

    if (b.action === "set_password") {
      const password = String(b.password ?? "");
      if (password.length < 8) return json({ error: "Password must be at least 8 characters" }, 400);
      const { error } = await admin.auth.admin.updateUserById(target.id, { password });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    // Use the login's own email (the people row could, in theory, drift from it).
    const { data: u, error: ue } = await admin.auth.admin.getUserById(target.id);
    const email = u?.user?.email;
    if (ue || !email) return json({ error: ue?.message ?? "This person has no login email" }, 400);
    const redirectTo = b.redirect_to ? String(b.redirect_to) : undefined;

    if (b.action === "reset_email") {
      const { error } = await admin.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) {
        const hint = /not authorized/i.test(error.message)
          ? " The app's email sender can only reach a few approved addresses right now. Use \"Copy a reset link\" or set a password instead."
          : "";
        return json({ error: error.message + hint }, 400);
      }
      return json({ ok: true, email });
    }

    const { data: link, error } = await admin.auth.admin.generateLink({ type: "recovery", email, options: { redirectTo } });
    if (error || !link?.properties?.action_link) return json({ error: error?.message ?? "Could not make a link" }, 400);
    return json({ ok: true, link: link.properties.action_link });
  }

  return json({ error: "Unknown action" }, 400);
}));
