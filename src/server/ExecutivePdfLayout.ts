import PDFDocument from "pdfkit";

export type PdfColumn = { label: string; weight: number; align?: "left" | "right" };
export type PdfBlock =
  | { type: "note"; text: string }
  | { type: "paragraphs"; lines: string[]; bullet?: boolean }
  | { type: "table"; columns: PdfColumn[]; rows: string[][] }
  | { type: "card"; kicker: string; title: string; body: string; meta: string };
export type ExecutivePdfLayout = {
  version: 1;
  period: string;
  comparison: string;
  generatedAt: string;
  summary: { label: string; status: string; detail: string }[];
  sections: { title: string; blocks: PdfBlock[] }[];
};

const C = {
  dark: "#102D35", text: "#192F38", quiet: "#415762", muted: "#516673", teal: "#086760",
  border: "#D7E2E5", wash: "#F3F8F8", pale: "#E7F4F0", white: "#FFFFFF", alternate: "#F5F8FA",
};

export function renderExecutiveLayout(opts: {
  businessName: string; title: string; layout: ExecutivePdfLayout; historical?: boolean;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, bufferPages: true, info: { Title: opts.title, Author: "ZapFlow" } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const x = 41, width = 513, top = 62, bottom = 781;
    let y = 0;
    const font = (size: number, bold = false, color: string = C.text) =>
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color);
    const measure = (s: string, w: number, size: number, bold = false) =>
      font(size, bold).heightOfString(s || " ", { width: w, lineGap: 2 });
    const draw = (s: string, xx: number, yy: number, w: number, size: number, bold = false, color: string = C.text, align: "left" | "right" = "left") =>
      font(size, bold, color).text(s, xx, yy, { width: w, lineGap: 2, align });

    function page() {
      doc.addPage();
      doc.rect(0, 0, 595.28, 7).fill(C.teal);
      draw("ZAPFLOW  /  INTELIGÊNCIA EXECUTIVA", x, 25, width, 8, true, C.teal);
      y = top;
    }
    function fit(height: number) { if (y + height > bottom && y > top) page(); }
    function paragraph(s: string, size = 9.5, bullet = false) {
      const t = bullet ? "•  " + s : s;
      const h = measure(t, width, size);
      fit(h + 6);
      draw(t, x, y, width, size, false, C.quiet);
      y += h + 6;
    }
    function note(s: string) {
      const h = measure(s, width - 24, 9) + 16;
      fit(h + 6);
      doc.roundedRect(x, y, width, h, 4).fill(C.wash);
      doc.rect(x, y + 4, 3, h - 8).fill(C.teal);
      draw(s, x + 12, y + 8, width - 24, 9, false, C.quiet);
      y += h + 9;
    }
    function card(b: Extract<PdfBlock, { type: "card" }>) {
      const w = width - 24;
      const titleH = measure(b.title, w, 11, true);
      const bodyH = measure(b.body, w, 9.5);
      const metaH = measure(b.meta, w, 8.5, true);
      const h = 39 + titleH + bodyH + metaH;
      fit(h + 10);
      doc.roundedRect(x, y, width, h, 5).fillAndStroke(C.white, C.border);
      draw(b.kicker, x + 12, y + 9, w, 8, true, C.teal);
      draw(b.title, x + 12, y + 23, w, 11, true);
      draw(b.body, x + 12, y + 27 + titleH, w, 9.5, false, C.quiet);
      draw(b.meta, x + 12, y + 31 + titleH + bodyH, w, 8.5, true, C.muted);
      y += h + 9;
    }
    function table(b: Extract<PdfBlock, { type: "table" }>) {
      if (!b.rows.length) { paragraph("Não há registros nesta seleção."); return; }
      const t = b.columns.reduce((n, col) => n + col.weight, 0);
      const widths = b.columns.map(col => width * col.weight / t);
      const positions = widths.map((_, i) => x + widths.slice(0, i).reduce((n, d) => n + d, 0));
      const head = b.columns.map(col => col.label);
      const height = (row: string[], bold: boolean) => 12 + Math.max(...widths.map((w,i) => measure(row[i] || "",w - 12,bold ? 8 : 9,bold || i === 0)));
      function line(row: string[], bg: string, bold: boolean) {
        const h = height(row, bold);
        doc.rect(x, y, width, h).fill(bg);
        b.columns.forEach((col, i) => {
          const value = row[i] || "";
          draw(value, positions[i] + 6, y + 6, widths[i] - 12, bold ? 8 : 9, bold || i === 0,
            bold ? C.white : value === "—" ? C.muted : C.text, col.align);
        });
        y += h;
        doc.moveTo(x, y).lineTo(x + width, y).strokeColor(C.border).lineWidth(0.5).stroke();
      }
      const headerH = height(head, true);
      fit(headerH + height(b.rows[0], false));
      line(head, C.dark, true);
      b.rows.forEach((row, i) => {
        const h = height(row, false);
        if (y + h > bottom) { page(); line(head, C.dark, true); }
        line(row, i % 2 ? C.alternate : C.white, false);
      });
      y += 11;
    }

    page();
    const l = opts.layout;
    const business = opts.businessName.slice(0, 110);
    const businessH = measure(business, width - 32, 10, true);
    const bannerH = 116 + businessH;
    doc.roundedRect(x, y, width, bannerH, 8).fill(C.dark);
    draw(business, x + 16, y + 13, width - 32, 10, true, "#A5EEE0");
    draw(opts.title, x + 16, y + 19 + businessH, width - 32, 24, true, C.white);
    draw(l.period, x + 16, y + 58 + businessH, width - 32, 12, true, C.white);
    draw(l.comparison, x + 16, y + 77 + businessH, width - 32, 9, false, "#DBEEEB");
    draw((opts.historical ? "Arquivo histórico  •  " : "Rede completa  •  ") + "Dados consultados em " + l.generatedAt, x + 16, y + 97 + businessH, width - 32, 8.5, false, "#DBEEEB");
    y += bannerH + 16;

    if (l.summary.length) {
      const gap = 8, w = (width - (l.summary.length - 1) * gap) / l.summary.length;
      const h = 63;
      l.summary.forEach((s, i) => {
        const left = x + i * (w + gap);
        doc.roundedRect(left, y, w, h, 5).fill(C.pale);
        draw(s.label, left + 9, y + 8, w - 18, 8.5, true, C.teal);
        draw(s.status, left + 9, y + 23, w - 18, 12, true);
        draw(s.detail, left + 9, y + 43, w - 18, 8, false, C.quiet);
      });
      y += h + 13;
    }
    const summaryLine = "Neste relatório: " + l.sections.slice(0, 3).map((s, i) => (i + 1) + ". " + s.title).join("   |   ");
    paragraph(summaryLine, 9);
    y += 7;

    l.sections.forEach((sec, idx) => {
      const first = sec.blocks[0];
      const minBlock = first?.type === "table" ? 58 : first?.type === "card" ? 95 : first?.type === "note" ? 50 : 30;
      const heading = String(idx + 1).padStart(2, "0") + "   " + sec.title;
      const headingH = measure(heading, width, 14, true);
      fit(headingH + minBlock + 14);
      doc.outline.addItem(sec.title);
      draw(heading, x, y, width, 14, true, C.teal);
      y += headingH + 8;
      for (const block of sec.blocks) {
        if (block.type === "note") note(block.text);
        else if (block.type === "card") card(block);
        else if (block.type === "table") table(block);
        else for (const line of block.lines) paragraph(line, 9.5, block.bullet);
      }
      y += 11;
    });

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.moveTo(x, 799).lineTo(x + width, 799).strokeColor(C.border).stroke();
      draw("Confidencial  •  Uso gerencial; não é demonstração contábil", x, 808, width - 87, 8, false, C.muted);
      draw(String(i + 1) + " / " + range.count, x + width - 80, 808, 80, 8, true, C.muted, "right");
    }
    doc.end();
  });
}
