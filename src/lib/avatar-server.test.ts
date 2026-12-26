import sharp from "sharp";
import { expect, it } from "vitest";
import { avatarNeedsCleaning, processAvatarData } from "@/lib/avatar-server";

const dataUrl = (type: string, bytes: Buffer) => `data:image/${type};base64,${bytes.toString("base64")}`;
const decode = (avatar: string | null) => sharp(Buffer.from(avatar!.split(",")[1], "base64"));

it("strips location metadata from small photos while keeping their orientation", async () => {
  const photo = await sharp({ create: { width: 80, height: 40, channels: 3, background: "#387389" } })
    .withMetadata({ orientation: 6 })
    .withExifMerge({ IFD3: { GPSLatitudeRef: "N", GPSLatitude: "31/1 14/1 0/1" } })
    .jpeg().toBuffer();
  expect((await sharp(photo).metadata()).exif?.includes(Buffer.from("N\0"))).toBe(true);
  const original = dataUrl("jpeg", photo);
  expect(await avatarNeedsCleaning(original)).toBe(true);
  expect(await avatarNeedsCleaning(dataUrl("webp", await sharp(photo).keepExif().webp().toBuffer()))).toBe(true);

  const stored = await processAvatarData(original);
  const metadata = await decode(stored).metadata();
  expect(metadata).toMatchObject({ format: "webp", width: 40, height: 80 });
  expect(metadata.exif).toBeUndefined();
  expect(await avatarNeedsCleaning(stored!)).toBe(false);
});

it("keeps animated avatars animated", async () => {
  const frames = Buffer.concat([Buffer.alloc(16 * 16 * 3, 0), Buffer.alloc(16 * 16 * 3, 255)]);
  const gif = await sharp(frames, { raw: { width: 16, height: 32, channels: 3, pageHeight: 16 } }).gif({ delay: [100, 100] }).toBuffer();
  expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(2);
  expect((await decode(await processAvatarData(dataUrl("gif", gif))).metadata()).pages).toBe(2);
});
