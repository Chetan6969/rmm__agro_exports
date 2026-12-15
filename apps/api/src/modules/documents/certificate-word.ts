/**
 * Annexure 1 (bank lodgement form) and the Bill of exchange as editable Word (.docx), built to match the
 * export team's templates. Values come from the certificate set (same shared values the PDF certificates use),
 * so the bank staff can open them in Word and adjust anything before lodging.
 */
import { AlignmentType, BorderStyle, Document, Footer, ImageRun, LineRuleType, Packer, Paragraph, Table, TableCell, TableRow, TextRun, VerticalAlign, WidthType } from 'docx';
import { parseAnnexureDocs } from '@rmm/shared';

type V = Record<string, string>;
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const FONT = 'Arial';
const BODY = 18; // 9pt (half-points)

const run = (text: string, opts: { bold?: boolean; size?: number } = {}) => new TextRun({ text, bold: opts.bold, size: opts.size ?? BODY, font: FONT });
const para = (children: TextRun[] | string, opts: { bold?: boolean; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; size?: number; spaceAfter?: number; spaceBefore?: number } = {}) =>
  new Paragraph({
    children: typeof children === 'string' ? [run(children, { bold: opts.bold, size: opts.size })] : children,
    alignment: opts.align,
    spacing: { after: opts.spaceAfter ?? 60, before: opts.spaceBefore ?? 0 },
  });
const heading = (text: string) => para(text, { bold: true, spaceBefore: 120, spaceAfter: 40 });

// Fields the user fills in from the LC copy: a value prints as typed, a blank prints as a highlighted
// placeholder so it is obvious what to paste (and easy to find) when the Word file is opened.
const HIGHLIGHT = 'yellow';
const placeholderRun = (text: string) => new TextRun({ text, italics: true, highlight: HIGHLIGHT, size: BODY, font: FONT });
/** A value run (bold by default), or a highlighted placeholder when the value is blank. */
const fillRun = (text: unknown, placeholder: string, bold = true) =>
  str(text).trim() ? run(str(text).trim(), { bold }) : placeholderRun(placeholder);
/** An address block as one paragraph per line, or a single highlighted placeholder paragraph when blank. */
const fillBlock = (value: unknown, placeholder: string): Paragraph[] => {
  const lines = str(value).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  return lines.length ? lines.map((l) => para(l, { spaceAfter: 0 })) : [new Paragraph({ spacing: { after: 0 }, children: [placeholderRun(placeholder)] })];
};

const noBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const thin = { style: BorderStyle.SINGLE, size: 4, color: '888888' };
const cellBorders = { top: thin, bottom: thin, left: thin, right: thin };

const textCell = (lines: string[], opts: { bold?: boolean; width?: number; shade?: boolean } = {}) =>
  new TableCell({
    width: opts.width ? { size: opts.width, type: WidthType.PERCENTAGE } : undefined,
    borders: cellBorders,
    shading: opts.shade ? { fill: 'EEF2F7' } : undefined,
    verticalAlign: VerticalAlign.CENTER,
    margins: { top: 20, bottom: 20, left: 60, right: 60 },
    children: (lines.length ? lines : ['']).map((l) => para(l, { bold: opts.bold, spaceAfter: 0 })),
  });

/** ☑ / ☐ lines inside a cell for a group of options. */
const checkCell = (options: string[], selected: string, width?: number) =>
  new TableCell({
    width: width ? { size: width, type: WidthType.PERCENTAGE } : undefined,
    borders: cellBorders,
    margins: { top: 20, bottom: 20, left: 60, right: 60 },
    children: options.map((o) => para([run(`${o.toLowerCase() === str(selected).trim().toLowerCase() ? '☑' : '☐'}  `), run(o, { bold: o.toLowerCase() === str(selected).trim().toLowerCase() })], { spaceAfter: 0 })),
  });

const row = (cells: TableCell[]) => new TableRow({ children: cells });
const table = (rows: TableRow[], widths?: number[]) =>
  new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, columnWidths: widths, rows });

/** A two-column "particulars | details" table. A detail may be a tick group. */
function kvTable(rows: ([string, string] | [string, { options: string[]; selected: string }])[], labelPct = 40) {
  return table(
    rows.map(([k, d]) =>
      row([
        textCell([k], { width: labelPct }),
        typeof d === 'string' ? textCell(str(d).split('\n'), { width: 100 - labelPct }) : checkCell(d.options, d.selected, 100 - labelPct),
      ]),
    ),
    [labelPct, 100 - labelPct],
  );
}

function signatureBlock(company: string, sig?: Buffer | null) {
  const kids: Paragraph[] = [para(`For ${company}`, { bold: true, spaceBefore: 240, spaceAfter: 40 })];
  if (sig) {
    try {
      const type = sig.length > 2 && sig[0] === 0xff && sig[1] === 0xd8 ? 'jpg' : 'png';
      kids.push(new Paragraph({ spacing: { after: 20 }, children: [new ImageRun({ type, data: sig, transformation: { width: 150, height: 55 } })] }));
    } catch {
      kids.push(para('', { spaceAfter: 400 }));
    }
  } else kids.push(para('', { spaceAfter: 400 }));
  kids.push(para('Authorised Signatory', { bold: true, spaceAfter: 40 }));
  return kids;
}

/** Pixel size of a PNG or JPEG buffer, so the letterhead keeps its aspect ratio. */
function imageSize(buf: Buffer): { w: number; h: number } {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let o = 2;
    while (o + 9 < buf.length) {
      if (buf[o] !== 0xff) { o++; continue; }
      const m = buf[o + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(o + 5), w: buf.readUInt16BE(o + 7) };
      o += 2 + buf.readUInt16BE(o + 2);
    }
  }
  return { w: 1000, h: 220 };
}

/** Company details for the footer (name, address and contacts on one line each), like the invoices. */
export type DocFooter = { name: string; address: string; contacts: string };
export type DocHeader = { logo?: Buffer | null; name: string; lines: string[]; footer?: DocFooter | null };

/** Just the company logo, top-right and size-capped (like the invoice). No company text — that goes in the footer. */
function headerParas(h?: DocHeader | null): Paragraph[] {
  if (!h || !h.logo) return [];
  try {
    const sz = imageSize(h.logo);
    // top-right, kept small: fit inside ~150 x 54, aspect preserved, so a square logo is not big & centred.
    let width = 150;
    let height = Math.round((width * sz.h) / sz.w);
    if (height > 54) {
      height = 54;
      width = Math.round((height * sz.w) / sz.h);
    }
    const type = h.logo.length > 2 && h.logo[0] === 0xff && h.logo[1] === 0xd8 ? 'jpg' : 'png';
    return [new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { after: 120 }, children: [new ImageRun({ type, data: h.logo, transformation: { width, height: Math.max(24, height) } })] })];
  } catch {
    return [];
  }
}

const noBorders = { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder };

/** The title centred on the page at the same level as the logo (top-right), in one borderless row. */
function logoTitleHeader(title: string, logo?: Buffer | null): (Paragraph | Table)[] {
  const titlePara = (after: number) => para(title, { bold: true, align: AlignmentType.CENTER, size: 26, spaceAfter: after });
  let img: ImageRun | null = null;
  if (logo) {
    try {
      const sz = imageSize(logo);
      let width = 150;
      let height = Math.round((width * sz.h) / sz.w);
      if (height > 54) {
        height = 54;
        width = Math.round((height * sz.w) / sz.h);
      }
      const type = logo.length > 2 && logo[0] === 0xff && logo[1] === 0xd8 ? 'jpg' : 'png';
      img = new ImageRun({ type, data: logo, transformation: { width, height: Math.max(24, height) } });
    } catch {
      img = null;
    }
  }
  if (!img) return [titlePara(200)];
  const cell = (children: Paragraph[], w: number) =>
    new TableCell({ width: { size: w, type: WidthType.PERCENTAGE }, borders: noBorders, verticalAlign: VerticalAlign.CENTER, margins: { top: 0, bottom: 0, left: 0, right: 0 }, children });
  const headerTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: [24, 52, 24],
    borders: { ...noBorders, insideHorizontal: noBorder, insideVertical: noBorder },
    rows: [
      new TableRow({
        children: [
          cell([para('', { spaceAfter: 0 })], 24),
          cell([titlePara(0)], 52),
          cell([new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { after: 0 }, children: [img] })], 24),
        ],
      }),
    ],
  });
  return [headerTable, para('', { spaceAfter: 160 })];
}

/** The company footer (name, address, contacts) on every page — a rule on top, like the invoice footer. */
function footerParas(f: DocFooter): Paragraph[] {
  const line = (text: string, opts: { bold?: boolean; size?: number; top?: boolean; after?: number }) =>
    new Paragraph({
      children: [run(text, { bold: opts.bold, size: opts.size })],
      alignment: AlignmentType.CENTER,
      spacing: { before: opts.top ? 60 : 0, after: opts.after ?? 10 },
      border: opts.top ? { top: { style: BorderStyle.SINGLE, size: 6, color: '888888', space: 4 } } : undefined,
    });
  const out = [line(f.name, { bold: true, size: 17, top: true, after: 10 })];
  if (f.address.trim()) out.push(line(f.address, { size: 14, after: 8 }));
  if (f.contacts.trim()) out.push(line(f.contacts, { size: 14, after: 0 }));
  return out;
}

async function build(children: (Paragraph | Table)[], footer?: DocFooter | null): Promise<Buffer> {
  const doc = new Document({
    styles: { default: { document: { run: { font: FONT, size: BODY } } } },
    sections: [
      {
        properties: { page: { margin: { top: 720, bottom: 720, left: 900, right: 900 } } },
        footers: footer ? { default: new Footer({ children: footerParas(footer) }) } : undefined,
        children,
      },
    ],
  });
  return Packer.toBuffer(doc);
}

// ------------------------------------------------------------------ Annexure 1
export async function annexureDocx(v: V, company: string, sig?: Buffer | null, header?: DocHeader | null): Promise<Buffer> {
  const docs = parseAnnexureDocs(v.ann_docs ?? '');
  const half = Math.ceil(docs.length / 2);
  const docRows: TableRow[] = [row([textCell(['Document List'], { bold: true, shade: true, width: 22 }), textCell(['Original'], { bold: true, shade: true, width: 14 }), textCell(['Copies'], { bold: true, shade: true, width: 14 }), textCell(['Document List'], { bold: true, shade: true, width: 22 }), textCell(['Original'], { bold: true, shade: true, width: 14 }), textCell(['Copies'], { bold: true, shade: true, width: 14 })])];
  for (let i = 0; i < half; i++) {
    const a = docs[i];
    const b = docs[i + half];
    docRows.push(row([textCell([a?.name ?? '']), textCell([a?.originals || '—']), textCell([a?.copies || '—']), textCell([b?.name ?? '']), textCell([b ? b.originals || '—' : '']), textCell([b ? b.copies || '—' : ''])]));
  }
  const lc = /under lc/i.test(v.ann_lodgement ?? '');
  const children: (Paragraph | Table)[] = [
    ...headerParas(header),
    para('ANNEXURE 1', { bold: true, align: AlignmentType.CENTER, size: 26, spaceAfter: 40 }),
    para('Lodgement (Non-LC/LC Bills)/Purchase/Discounting/Regularisation of Exports Documents', { bold: true, align: AlignmentType.CENTER, spaceAfter: 20 }),
    para('[Please fill details if applicable]', { bold: true, align: AlignmentType.CENTER, spaceAfter: 120 }),

    heading('1. INSTRUCTIONS (Tick ✓ as applicable)'),
    table(
      [
        row([textCell(['A. Type of Lodgement'], { bold: true, shade: true, width: 50 }), textCell(['B. Release of Documents'], { bold: true, shade: true, width: 50 })]),
        row([
          checkCell(['Collection (URC 522 – Non LC)', 'Under LC', 'Purchase / Discount', 'Regularisation of Advance', 'Regularisation of Inward Remittance'], v.ann_lodgement ?? '', 50),
          new TableCell({
            width: { size: 50, type: WidthType.PERCENTAGE },
            borders: cellBorders,
            margins: { top: 20, bottom: 20, left: 60, right: 60 },
            children: [
              ...['Payment', 'On approval basis'].map((o) => para([run(`${o.toLowerCase() === str(v.ann_release).trim().toLowerCase() ? '☑' : '☐'}  `), run(o, { bold: o.toLowerCase() === str(v.ann_release).trim().toLowerCase() })], { spaceAfter: 0 })),
              para([run(`${/yes/i.test(v.ann_scrutiny ?? '') ? '☑' : '☐'}  `), run('With Scrutiny')], { spaceAfter: 0 }),
              ...['Direct to Buyer', 'Direct to Bank'].map((o) => para([run(`${o.toLowerCase() === str(v.ann_dispatch).trim().toLowerCase() ? '☑' : '☐'}  `), run(o, { bold: o.toLowerCase() === str(v.ann_dispatch).trim().toLowerCase() })], { spaceAfter: 0 })),
            ],
          }),
        ]),
      ],
      [50, 50],
    ),
    para([run('Name & Address for Dispatch: ', { bold: true }), run(v.dispatch_address || '-', { bold: true })], { spaceBefore: 80, spaceAfter: 120 }),

    heading('2. EXPORTER & BILL DETAILS'),
    kvTable([
      ['Exporter (Drawer)', v.exporter_name],
      ['IEC/IEPAN Code', v.iec],
      ['LEI Code (mandatory for remittance value above INR 50 Crs)', v.lei_code ?? ''],
      ['Buyer/Consignee', v.buyer_consignee],
      ['Drawee (if different)', v.drawee ?? ''],
      ['Country', v.country],
      ['Nature of Transaction', { options: ['LC', 'Non LC'], selected: lc ? 'LC' : 'Non LC' }],
      ['Bill Currency & Amount', `${v.currency} - ${v.invoice_amount}`],
      ['Tenor', v.tenor ?? ''],
    ]),

    heading('3. LC DETAILS (IF APPLICABLE):'),
    kvTable([
      ['LC Number & Date', [v.lc_no, v.lc_date && `DATE ${v.lc_date}`].filter(Boolean).join(' ')],
      ['Issuing Bank & Country', v.issuing_bank ?? ''],
      ['LC Currency & Amount', v.lc_amount ?? ''],
      ['Bill Ref No. & Due Date', [v.invoice_no, v.tenor].filter(Boolean).join(' – ')],
      ['Send discrepant docs on approval basis', { options: ['Yes', 'No'], selected: v.ann_discrepant ?? '' }],
    ]),

    heading('4. TRANSACTION DETAILS'),
    table(
      [
        row([textCell(['Shipping Bill/EDF No.'], { bold: true, shade: true, width: 34 }), textCell(['Shipping Bill/EDF Date'], { bold: true, shade: true, width: 33 }), textCell(['Port Code'], { bold: true, shade: true, width: 33 })]),
        row([textCell([v.shipping_bill_no ?? '']), textCell([v.shipping_bill_date ?? '']), textCell([v.port_code ?? ''])]),
      ],
      [34, 33, 33],
    ),
    para('* Above details are applicable for EDI ports; for non-EDI please submit the EDF form.', { size: 15, spaceBefore: 20 }),

    heading('5. DOCUMENTS SUBMITTED — we enclose herewith the following export documents:'),
    table(docRows, [22, 14, 14, 22, 14, 14]),

    heading('6. FINANCIAL INSTRUCTIONS'),
    kvTable([
      ['Credit Account No.', v.account_no],
      ['Adjust Packing Credit', { options: ['Yes', 'No'], selected: v.ann_adjust_pc ?? '' }],
      ['Export Packing Credit (EPC) Ref No.', v.ann_epc_ref ?? ''],
      ['Adjust against FIR/FIRC', v.ann_firc ?? ''],
      ['Charges to be recovered from', { options: ['Buyer', 'Exporter'], selected: v.ann_charges_from ?? '' }],
      ['Interest to be collected', { options: ['Yes', 'No'], selected: v.ann_interest ?? '' }],
      ['Interest Rate & Period', v.ann_interest_rate ?? ''],
    ]),

    heading('7. EXCEPTION HANDLING'),
    kvTable([
      ['Delay in submission (>21 days for goods / >30 days for services)', { options: ['Yes', 'No'], selected: v.ann_delay ?? '' }],
      ['Reason for delay', v.ann_delay_reason ?? ''],
      ['Protest instructions', { options: ['Protest', 'Do not protest'], selected: v.ann_protest ?? '' }],
    ]),

    heading('8. Third Party Transaction (IF APPLICABLE):'),
    table(
      [
        row([textCell(['Sr No.'], { bold: true, shade: true, width: 8 }), textCell(['Particulars'], { bold: true, shade: true, width: 42 }), textCell(['Details'], { bold: true, shade: true, width: 50 })]),
        row([textCell(['1']), textCell(['Name & address of Buyer']), textCell([v.ann_tp_buyer ?? ''])]),
        row([textCell(['2']), textCell(['Name & country of the Remitter (third party details)']), textCell([v.ann_tp_remitter ?? ''])]),
        row([textCell(['3']), textCell(['Reason for receiving the payment from Third Party']), textCell([v.ann_tp_reason ?? ''])]),
      ],
      [8, 42, 50],
    ),
  ];
  const bank = v.bank_short || 'Axis Bank Ltd.';
  const decl = [
    `We hereby authorise you to debit applicable charges for this request to our Account No. ${v.account_no} maintained with ${bank}.`,
  ];
  children.push(para(decl[0], { spaceBefore: 120 }), para('Declarations', { bold: true }), para('We hereby declare and undertake that:'));
  for (const t of [
    `We shall provide ${bank} with such information, documents, clarifications and declarations as may be required for processing the transaction or for regulatory purposes.`,
    `We authorize ${bank} to disclose transaction-related information and documents to RBI or any regulatory, statutory, supervisory or enforcement authority, wherever required under applicable laws.`,
    `We agree to indemnify and keep ${bank} indemnified against any loss, claim, penalty, cost or expense arising from any incorrect information furnished by us or non-compliance relating to the transaction.`,
    `We understand that any non-compliance with applicable regulatory requirements may result in rejection, discontinuation, reporting or such other action as deemed appropriate by ${bank}.`,
    'The third-party remittance is being received from an FATF-compliant country and relates directly to the underlying export transaction. (If applicable)',
  ])
    children.push(para(`•  ${t}`));
  children.push(
    para('FEMA DECLARATION: The declaration-cum-undertaking under Sec 10(5), Chapter III of FEMA, 1999 is enclosed as under:', { bold: true, spaceBefore: 80 }),
    para('I/We declare that the captioned transaction does not involve and is not designed for the purpose of any contravention or evasion of the provision of the Foreign Exchange Management Act 1999 or any rule, regulations, notification, direction or order issued there under.'),
    para('I/We also hereby agree and undertake to give such information/documents as will reasonably satisfy you about this transaction in terms of the above declaration. I/We also understand that if I/We refuse to comply with any such requirement or make only unsatisfactory compliance therewith, the bank shall refuse in writing to undertake the transaction and shall if it has reason to believe that any contravention/evasion is contemplated by me/us report the matter to Reserve Bank of India.'),
    para('I/We declare and also understand that the foreign exchange to be acquired by me/us pursuant to this application shall be used by me/us only for the purpose for which it is acquired and that the conditions subject to which the exchange is granted will be complied with.'),
    para('Sanctions Compliance Declaration', { bold: true, spaceBefore: 80 }),
    para(`I/We confirm that I/we are aware of ${bank}'s Sanctions Policy and that ${bank}, including its subsidiaries and affiliates (the "Group"), is firmly committed to complying with all applicable sanctions laws (as imposed by UN, US, UK, EU or any other Government and/or Regulatory authorities) that are legally binding upon the Group and its businesses.`),
    para('I/We understand that the Bank may decline, reject, suspend, delay or return any transaction which directly or indirectly involves sanctioned countries, territories, regions, persons, entities, vessels, ports or goods restricted under applicable sanctions laws / regulations.'),
    para(`I/We confirm that the shipment, goods, services, parties involved and any transhipment arrangements relating to this transaction do not involve any country, territory, region, person or entity that is subject to sanctions or restrictions under the sanctions laws/ regulations followed by ${bank} from time to time.`),
    para('We further confirm that the undersigned is duly authorized to execute this Declaration-cum-Undertaking on behalf of the Company/Firm, and the Bank may rely upon the same for processing the subject transaction(s).'),
    para('Thanking You,', { spaceBefore: 80 }),
    para('Yours Faithfully'),
    ...signatureBlock(company, sig),
    para(`Date: ${v.ann_date ?? ''}`),
  );
  return build(children);
}

// ------------------------------------------------------------------ Bill of exchange
export async function billOfExchangeDocx(v: V, company: string, sig?: Buffer | null, header?: DocHeader | null): Promise<Buffer> {
  const oneLine = (s: string) => str(s).split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join(' ');
  const body = new Paragraph({
    spacing: { after: 200, line: 264, lineRule: LineRuleType.AUTO },
    alignment: AlignmentType.JUSTIFIED,
    children: [
      run('PLEASE PAY '),
      run(`${v.currency_symbol} ${v.invoice_amount} `, { bold: true }),
      run('(IN WORDS) '),
      run(`${v.amount_words}`, { bold: true }),
      run(`, ${v.tenor || 'AT SIGHT'}, THE FIRST/SECOND OF EXCHANGE (SECOND/FIRST OF THE SAME TENOR AND DATE BEING UNPAID) TO THE ORDER OF `),
      run(`${v.bank_name}`, { bold: true }),
      run(`, ADDRESS : ${oneLine(v.bank_address)}, A/C NO. `),
      run(`${v.account_no}`, { bold: true }),
      run(', IFSC CODE '),
      run(`${v.ifsc}`, { bold: true }),
      run(', SWIFT CODE: '),
      run(`${v.swift}`, { bold: true }),
      run(` FOR ${v.currency_symbol} ${v.invoice_amount}, VIDE OUR INVOICE NO. `),
      run(`${v.invoice_no}`, { bold: true }),
      run(' DATED : '),
      run(`${v.invoice_date}`, { bold: true }),
      run(' PERTAINING TO SHIPMENT OF '),
      run(`${v.net_weight}`, { bold: true }),
      run(` ${v.product_name || 'INDIAN BASMATI RICE'} SHIPPED VIDE BILL OF LADING NO:- `),
      run(`${v.bl_no}`, { bold: true }),
    ],
  });
  const children: (Paragraph | Table)[] = [
    ...logoTitleHeader('BILL OF EXCHANGE', header?.logo),
    new Paragraph({
      spacing: { after: 160, line: 264, lineRule: LineRuleType.AUTO },
      alignment: AlignmentType.JUSTIFIED,
      children: [
        run('DRAWN UNDER LC NO.: '),
        fillRun(v.lc_no, '[LC NO.]'),
        run(' DATED '),
        fillRun(v.lc_date, '[LC DATE]'),
        run(' OF '),
        fillRun(oneLine(v.dispatch_address), '[PASTE LC ISSUING BANK NAME & FULL ADDRESS FROM THE LC COPY]', false),
        run('.'),
      ],
    }),
    new Paragraph({ spacing: { after: 120 }, children: [run('EXCHANGE FOR '), run(`${v.currency_symbol} : `), run(v.invoice_amount, { bold: true })] }),
    new Paragraph({
      spacing: { after: 200 },
      children: [run('NO. '), run(`${v.invoice_no}`, { bold: true }), run('\t\t\tDATED: '), run(`${v.boe_date ?? ''}`, { bold: true })],
    }),
    body,
    para('DRAWEE', { bold: true, spaceBefore: 120 }),
    ...fillBlock(v.drawee, '[DRAWEE — BANK NAME & ADDRESS, e.g. THE AL INMA BANK (SNB), RIYADH, SAUDI ARABIA]'),
    para('TO', { bold: true, spaceBefore: 120 }),
    ...fillBlock(v.dispatch_address, '[PASTE LC ISSUING BANK NAME & FULL ADDRESS FROM THE LC COPY]'),
    ...signatureBlock(company, sig),
  ];
  return build(children, header?.footer ?? null);
}
