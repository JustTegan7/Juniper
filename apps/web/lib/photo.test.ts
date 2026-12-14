import { describe, expect, it } from "vitest";
import { sniffImage, thumbnailUrl } from "./photo";

describe("sniffImage", () => {
  it("recognises jpeg, png and webp", () => {
    expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe("jpeg");
    expect(sniffImage(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("png");
    expect(sniffImage(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("webp");
  });
  it("rejects other files, including html and svg renamed as images", () => {
    expect(sniffImage(new TextEncoder().encode("<html><script>alert(1)</script>"))).toBeNull();
    expect(sniffImage(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
  });
});

describe("thumbnailUrl", () => {
  it("asks Wix for a small square and leaves other links alone", () => {
    expect(thumbnailUrl("https://static.wixstatic.com/media/abc_123~mv2.jpg/v1/fill/w_300/abc.avif", 48)).toBe(
      "https://static.wixstatic.com/media/abc_123~mv2.jpg/v1/fill/w_96,h_96,al_c,q_80,enc_auto/abc_123~mv2.jpg",
    );
    expect(thumbnailUrl("https://static.wixstatic.com/media/abc_123.jpg", 48)).toContain("/media/abc_123.jpg/v1/fill/w_96,h_96");
    expect(thumbnailUrl("https://blob.example.com/p.jpg", 48)).toBe("https://blob.example.com/p.jpg");
    expect(thumbnailUrl(null, 48)).toBeNull();
    expect(thumbnailUrl("  ", 48)).toBeNull();
  });
});
