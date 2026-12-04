import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isManager } from "@evergreen/core";
import { getCtx } from "../../../lib/services/ctx";
import { loadHelcimSettings } from "../../../lib/services/helcim-connection";
import { loadBusinessHours } from "../../../lib/services/hours";
import { appUrl } from "../../../lib/platform";
import { BookingRules, BusinessDetails, BusinessHoursForm, ContactForm, HelcimForm, InventoryForm, ShopForm, EmbedSnippet, TimeRulesForm, VocabularyForm } from "./SettingsForms";

export const metadata: Metadata = { title: "Settings" };

function Section({ id, title, children, note }: { id: string; title: string; children: React.ReactNode; note?: string }) {
  return (
    <section className="card p-5" aria-labelledby={id}>
      <h2 id={id} className="font-bold">{title}</h2>
      {note && <p className="mt-1 text-sm text-muted">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export default async function SettingsPage() {
  const ctx = await getCtx();
  // Owners and managers only. Team members go back to their day.
  if (!isManager(ctx.role)) redirect("/today");
  const ws = ctx.workspace;
  const hours = await loadBusinessHours(ws.id);
  const base = appUrl();
  const helcim = ctx.role === "owner" ? await loadHelcimSettings(ctx) : null;
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold">Settings</h1>
      <Section id="h-link" title="Online booking link" note="Share this link, add it to Instagram and Google, or put the booking page right on your website.">
        <EmbedSnippet bookingUrl={`${base}/b/${ws.slug}`} embedUrl={`${base}/embed/${ws.slug}`} scriptUrl={`${base}/embed.js`} slug={ws.slug} />
      </Section>
      <Section id="h-biz" title="Business">
        <BusinessDetails initial={{ name: ws.name, timezone: ws.timezone, brandColor: ws.brandColor }} />
      </Section>
      <Section id="h-hours" title="Business hours" note="Online booking only offers times inside these hours. Staff can still book outside them from the calendar.">
        <BusinessHoursForm initial={hours} />
      </Section>
      <Section id="h-booking" title="Booking rules">
        <BookingRules initial={ws.settings.booking} />
      </Section>
      <Section id="h-contact" title="Contact details" note="Shown on the booking page and in client emails.">
        <ContactForm initial={ws.settings.contact} />
      </Section>
      <Section id="h-time" title="Time clock rules" note={ctx.role === "owner" ? "Defaults follow Washington State: overtime after 40 hours a week, a 30 minute meal break for shifts over 5 hours. Check with your payroll provider before changing them." : "Only an owner can change these."}>
        <TimeRulesForm initial={ws.settings.time} disabled={ctx.role !== "owner"} />
      </Section>
      <Section id="h-shop" title="Shop and register" note="Turn this on to sell products at the counter. It adds Products and Register to the menu.">
        <ShopForm initial={ws.settings.shop} />
      </Section>
      {ws.settings.shop.enabled && (
        <Section id="h-inventory" title="Inventory" note="Scan station labels, buy prices and eBay listings. For stores that buy in used goods.">
          <InventoryForm initial={ws.settings.inventory} />
        </Section>
      )}
      {helcim && (
        <Section id="h-helcim" title="Card payments (Helcim)" note="Connect your Helcim account so the register can take card payments on your Helcim devices and the online shop can take cards. Tokens are stored encrypted and are never shown again.">
          <HelcimForm initial={helcim} webhookBase={`${base}/api/webhooks/helcim`} />
        </Section>
      )}
      <Section id="h-words" title="Words" note="What your business calls things. Leave blank to use the default for your industry.">
        <VocabularyForm initial={ws.vocab} />
      </Section>
    </div>
  );
}
