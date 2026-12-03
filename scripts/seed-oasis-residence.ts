import "dotenv/config";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ItineraryStatus, Role } from "@prisma/client";
import { prisma } from "../src/db/prisma.js";
import { generateUniqueAccommodationSlug } from "../src/lib/slug.js";
import { updateAccommodationSchema } from "../src/routes/accommodations/accommodations.schemas.js";

/**
 * Loads Oasis Residence (scripts/data/oasis-residence.json) into the
 * accommodations table so it appears under "Our Lodges" next to Kudu Lodge.
 *
 * The photographs are NOT uploaded anywhere: they ship with the website under
 * public/media/oasis/ and the image rows store site-relative URLs
 * (/media/oasis/<file>), which the public site serves itself. Deploy the
 * website with those files before (or together with) running this script.
 *
 * - No row yet  -> creates one (DRAFT, or PUBLISHED with --publish) with all
 *                  content, its gallery and the first image as the hero.
 * - Row exists  -> brings the content fields up to date. A PUBLISHED row is
 *                  not edited live: the changes are staged as an
 *                  AccommodationRevision for an admin to apply via "Publish
 *                  changes" in the dashboard (pass --direct to write straight
 *                  to the live row). Missing gallery images are added; images
 *                  already there are left alone. --publish also publishes a
 *                  DRAFT/IN_REVIEW row.
 *
 * Idempotent. Previous values are saved to scripts/data/backups/ before any
 * write to an existing row. Price stays "on request"; coordinates are not set
 * (the source has none) — add a map pin from the dashboard if wanted.
 *
 * Run with: npx tsx scripts/seed-oasis-residence.ts [--publish] [--direct] [--slug=..]
 *
 * Against any non-local database (e.g. production on Render) it runs as a
 * DRY RUN that only reports what it would do. Add --confirm-production to write:
 *
 *   npx tsx scripts/seed-oasis-residence.ts --publish --confirm-production
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const MEDIA_DIR = "/media/oasis";
const WEBSITE_MEDIA = join(__dirname, "..", "..", "macho-halisi-website", "public", MEDIA_DIR);

const CONTENT_FIELDS = [
  "type",
  "serviceTier",
  "locationText",
  "description",
  "amenities",
  "tagline",
  "spaces",
  "nearbyPlaces",
  "activities",
] as const;

interface ImageSpec {
  file: string;
  altText: string;
}

function arg(name: string): string | undefined {
  return process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
}

function isLocalDatabase(): boolean {
  try {
    const host = new URL(process.env.DATABASE_URL ?? "").hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

// Order-insensitive deep compare: Postgres JSONB reorders object keys, so a
// plain JSON.stringify would report unchanged content as different. Null and
// missing keys are treated alike.
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>)
            .filter(([, x]) => x !== null && x !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, canonical(x)])
        )
      : v;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a ?? null)) === JSON.stringify(canonical(b ?? null));
const short = (v: unknown) => JSON.stringify(v ?? null).slice(0, 70);

async function main() {
  const dryRun = !isLocalDatabase() && !process.argv.includes("--confirm-production");
  const direct = process.argv.includes("--direct");
  const publish = process.argv.includes("--publish");
  const host = new URL(process.env.DATABASE_URL ?? "postgresql://unknown").hostname;
  console.log(`Database: ${host}${dryRun ? " (DRY RUN — pass --confirm-production to write)" : ""}`);

  const raw = JSON.parse(readFileSync(join(__dirname, "data", "oasis-residence.json"), "utf8"));
  const { name, images, ...rest } = raw as { name: string; images: ImageSpec[] } & Record<string, unknown>;
  // Same schema the API validates against, so a bad content file fails here
  // rather than leaving a revision that can't be published.
  const parsed = updateAccommodationSchema.parse(rest);
  const content = parsed as Record<(typeof CONTENT_FIELDS)[number], any>;
  if (!images?.length) throw new Error("oasis-residence.json has no images");

  if (existsSync(WEBSITE_MEDIA)) {
    const missing = images.filter((i) => !existsSync(join(WEBSITE_MEDIA, i.file)));
    if (missing.length) throw new Error(`Image files missing from ${WEBSITE_MEDIA}: ${missing.map((m) => m.file).join(", ")}`);
  } else {
    console.warn(`Note: ${WEBSITE_MEDIA} not found here — image files were not checked.`);
  }
  const imageRows = images.map((img, i) => ({ url: `${MEDIA_DIR}/${img.file}`, altText: img.altText, sortOrder: i }));

  const slugArg = arg("slug");
  const matches = await prisma.accommodation.findMany({
    where: slugArg ? { slug: slugArg } : { name: { contains: "oasis residence", mode: "insensitive" } },
  });
  if (matches.length > 1) {
    console.error("Several accommodations match — re-run with --slug=<slug>:");
    for (const m of matches) console.error(`  ${m.slug}  (${m.name}, ${m.status})`);
    process.exit(1);
  }
  const existing = matches[0];
  const existingImages = existing ? await prisma.accommodationImage.findMany({ where: { accommodationId: existing.id } }) : [];

  // ── Create ───────────────────────────────────────────────────────────────
  if (!existing) {
    const author = await prisma.user.findFirst({ where: { role: Role.ADMIN, isActive: true } });
    if (!author) throw new Error("No active ADMIN user to author the accommodation");
    const status = publish ? ItineraryStatus.PUBLISHED : ItineraryStatus.DRAFT;
    console.log(`Would create "${name}" as ${status} with ${imageRows.length} gallery images (hero: ${imageRows[0].url}).`);
    if (dryRun) return;

    const slug = await generateUniqueAccommodationSlug(name);
    const created = await prisma.accommodation.create({
      data: {
        name,
        slug,
        status,
        publishedAt: publish ? new Date() : null,
        authorId: author.id,
        priceOnRequest: true,
        ...parsed,
        type: parsed.type!,
        serviceTier: parsed.serviceTier!,
        locationText: parsed.locationText!,
        images: { create: imageRows },
      },
      include: { images: { orderBy: { sortOrder: "asc" } } },
    });
    await prisma.accommodation.update({ where: { id: created.id }, data: { heroImageId: created.images[0].id } });
    console.log(`Created ${created.slug} (${status}) with ${created.images.length} images.`);
    if (!publish) console.log("It is a DRAFT: publish it from the dashboard, or re-run with --publish.");
    return;
  }

  // ── Update ───────────────────────────────────────────────────────────────
  console.log(`Found: ${existing.slug} (${existing.name}, ${existing.status})`);

  const changed = CONTENT_FIELDS.filter((f) => !same(existing[f], content[f]));
  for (const f of changed) console.log(`  ~ ${f}: ${short(existing[f])} -> ${short(content[f])}`);

  const have = new Set(existingImages.map((i) => i.url));
  const newImages = imageRows.filter((i) => !have.has(i.url));
  if (newImages.length) console.log(`  + ${newImages.length} gallery image(s) to add`);

  const needsPublish = publish && existing.status !== ItineraryStatus.PUBLISHED;
  if (needsPublish) console.log(`  ~ status: ${existing.status} -> PUBLISHED`);

  if (changed.length === 0 && newImages.length === 0 && !needsPublish && existing.heroImageId) {
    console.log("Already up to date — nothing to do.");
    return;
  }

  const staged = existing.status === ItineraryStatus.PUBLISHED && !direct && changed.length > 0;
  if (changed.length) {
    console.log(staged ? "Published row: content will be staged as a pending revision for admin review." : "Content will be written directly to the row.");
  }
  if (dryRun) return;

  mkdirSync(join(__dirname, "data", "backups"), { recursive: true });
  const backup = join(__dirname, "data", "backups", `oasis-${existing.slug}-${Date.now()}.json`);
  writeFileSync(backup, JSON.stringify(Object.fromEntries(CONTENT_FIELDS.map((f) => [f, existing[f]])), null, 2));
  console.log(`Backup: ${backup}`);

  if (newImages.length) {
    await prisma.accommodationImage.createMany({
      data: newImages.map((i) => ({ ...i, accommodationId: existing.id })),
    });
  }
  if (!existing.heroImageId) {
    const first = await prisma.accommodationImage.findFirst({
      where: { accommodationId: existing.id },
      orderBy: { sortOrder: "asc" },
    });
    if (first) await prisma.accommodation.update({ where: { id: existing.id }, data: { heroImageId: first.id } });
  }

  const patch: any = Object.fromEntries(changed.map((f) => [f, content[f]]));
  if (changed.length && staged) {
    const editor = await prisma.user.findFirst({ where: { role: Role.ADMIN, isActive: true } });
    if (!editor) throw new Error("No active ADMIN user to attribute the revision to");
    const pending = await prisma.accommodationRevision.findUnique({ where: { accommodationId: existing.id } });
    // Merge over any edit already awaiting review rather than clobbering it.
    const data: any = { ...((pending?.data as object | null) ?? {}), ...patch };
    await prisma.accommodationRevision.upsert({
      where: { accommodationId: existing.id },
      create: { accommodationId: existing.id, data, editorId: editor.id },
      update: { data, editorId: editor.id },
    });
    console.log("Staged. An admin can review and apply it with 'Publish changes' in the dashboard.");
  } else if (changed.length || needsPublish) {
    await prisma.accommodation.update({
      where: { id: existing.id },
      data: {
        ...patch,
        ...(needsPublish ? { status: ItineraryStatus.PUBLISHED, publishedAt: new Date() } : {}),
      },
    });
    console.log(needsPublish ? "Updated and published." : "Updated.");
  }
  console.log("Done.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
