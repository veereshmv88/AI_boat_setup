/**
 * Client-side PDF (pdfjs-dist) and PowerPoint PPTX (jszip) text extraction
 * for standalone mobile APK operation without a backend server.
 */

import JSZip from "jszip";
import * as pdfjsLib from "pdfjs-dist";

// Configure PDF.js worker via Vite-bundled module URL
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

export async function extractPdfTextClient(
  file: File
): Promise<{ text: string; pageCount: number }> {
  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
  const pageCount = pdf.numPages;
  const pages: string[] = [];

  for (let i = 1; i <= Math.min(pageCount, 80); i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const strings = content.items
      .map((item) => ("str" in item ? String(item.str) : ""))
      .filter(Boolean);
    const pageText = strings.join(" ").replace(/\s+/g, " ").trim();
    if (pageText) {
      pages.push(`[Page ${i}]\n${pageText}`);
    }
  }

  return {
    text: pages.join("\n\n"),
    pageCount,
  };
}

export async function extractPptxTextClient(
  file: File
): Promise<{ text: string; pageCount: number }> {
  const buf = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(buf);

  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
      const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
      return na - nb;
    });

  const slides: string[] = [];
  const parser = typeof DOMParser !== "undefined" ? new DOMParser() : null;

  for (let idx = 0; idx < slideFiles.length; idx++) {
    const xmlStr = await zip.files[slideFiles[idx]].async("string");
    let slideText = "";
    if (parser) {
      const doc = parser.parseFromString(xmlStr, "application/xml");
      const nodes = Array.from(doc.getElementsByTagName("a:t"));
      slideText = nodes
        .map((n) => n.textContent?.trim() || "")
        .filter(Boolean)
        .join(" ");
    } else {
      slideText = xmlStr
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    }
    if (slideText) {
      slides.push(`[Slide ${idx + 1}]\n${slideText}`);
    }
  }

  return {
    text: slides.join("\n\n"),
    pageCount: slideFiles.length || 1,
  };
}
