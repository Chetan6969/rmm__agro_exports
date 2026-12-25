import { DOC_LIST, ENTITY_LIST, MENU_ORDER, type Action, type EntityDef } from '@rmm/shared';
import {
  Banknote,
  Calculator,
  Wallet,
  BarChart3,
  Boxes,
  Building2,
  Factory,
  FileBarChart2,
  FileDown,
  FileInput,
  FileCheck2,
  FileSignature,
  FileText,
  Globe2,
  Hash,
  History,
  House,
  Landmark,
  ListChecks,
  LayoutDashboard,
  Contact,
  Inbox,
  Radar,
  ReceiptText,
  ShoppingCart,
  Workflow,
  FilePlus2,
  FolderOpen,
  Mail,
  MailSearch,
  type LucideIcon,
  Package,
  PackageCheck,
  Percent,
  Receipt,
  ScrollText,
  Share2,
  Shield,
  ShieldCheck,
  Ship,
  Trash2,
  Users,
  UserCog,
} from 'lucide-react';

export interface NavItem {
  id: string;
  label: string;
  path: string;
  group: string;
  perm?: [string, Action];
  /** Hidden "Directors" board: shown ONLY to users on the directors allowlist (session.isDirector),
   *  regardless of permissions or super-admin status. */
  director?: boolean;
  keywords?: string;
  icon?: LucideIcon;
}

const entities = ENTITY_LIST as readonly EntityDef[];

/** The freight quotation section and the masters that live in it (not under Masters). */
export const FREIGHT = 'Freight quotations';
export const FLOW = 'Planning';
/** Hidden board for directors only (payments & pipeline) — never shown to other users. */
export const DIRECTORS = 'Directors';
export const PURCHASE = 'Purchases';
const FREIGHT_MASTERS = ['freightContacts', 'mailTemplates'];
// Old certificate system (certificate documents + templates + self sealing), replaced by Certificate sets: kept in the data, removed from the menu.
const HIDDEN_DOCS = ['certificates', 'selfSealings'];
const HIDDEN_MASTERS = ['certificateTemplates'];

const DOC_ICONS: Record<string, LucideIcon> = { proformaInvoices: FileSignature, productionOrders: Factory, commercialInvoices: Receipt };

/** Every screen in one list: drives the sidebar and the command palette. */
export const NAV: NavItem[] = [
  { id: 'home', label: 'Home', path: '/', group: 'General', icon: House },
  { id: 'mis', label: 'Export overview', path: '/mis', group: 'MIS', perm: ['mis.dashboard', 'view'], keywords: 'dashboard analytics graphs payments receivables pending received orders kpi', icon: LayoutDashboard },
  { id: 'mis-trade', label: 'Trade analytics', path: '/mis/trade', group: 'MIS', perm: ['mis.dashboard', 'view'], keywords: 'country destination port incoterm market export', icon: Globe2 },
  { id: 'mis-buyers', label: 'Buyers', path: '/mis/buyers', group: 'MIS', perm: ['mis.dashboard', 'view'], keywords: 'customer buyer intelligence repeat outstanding aov', icon: Users },
  { id: 'mis-orders', label: 'Orders & contracts', path: '/mis/orders', group: 'MIS', perm: ['mis.dashboard', 'view'], keywords: 'proforma order contract fulfilment executed value', icon: PackageCheck },
  { id: 'mis-logistics', label: 'Logistics', path: '/mis/logistics', group: 'MIS', perm: ['mis.dashboard', 'view'], keywords: 'shipment vessel bl container pipeline freight charges', icon: Ship },
  { id: 'mis-financial', label: 'Financial & forex', path: '/mis/financial', group: 'MIS', perm: ['mis.dashboard', 'view'], keywords: 'currency forex lc exchange rate received pending revenue', icon: Banknote },
  { id: 'mis-products', label: 'Product analytics', path: '/mis/products', group: 'MIS', perm: ['mis.dashboard', 'view'], keywords: 'variety grade processing crop year product volume', icon: Boxes },
  { id: 'mis-docs', label: 'Documentation', path: '/mis/documentation', group: 'MIS', perm: ['mis.dashboard', 'view'], keywords: 'compliance certificate checklist documents obl', icon: FileCheck2 },
  { id: 'mis-reports', label: 'Custom reports', path: '/mis/reports', group: 'MIS', perm: ['mis.dashboard', 'view'], keywords: 'report export csv dataset builder', icon: FileBarChart2 },
  // Hidden Directors board — only users on the directors allowlist (session.isDirector) ever see this.
  { id: 'directors', label: 'Directors board', path: '/directors', group: DIRECTORS, director: true, keywords: 'directors confidential private payments receivable due overdue upcoming pipeline collection money mis board', icon: Landmark },
  { id: 'directors-hedging', label: 'Dollar hedging', path: '/directors/hedging', group: DIRECTORS, director: true, keywords: 'dollar hedging hedge forward contract option collar future pcfc usd inr currency exposure cover mtm mark to market maturity rollover', icon: ShieldCheck },
  { id: 'directors-interest', label: 'Export interest', path: '/directors/interest', group: DIRECTORS, director: true, keywords: 'interest usance overdue late payment bill discounting negotiation packing credit pcfc epc subvention interest equalisation', icon: Percent },
  { id: 'directors-costing', label: 'Shipment costing', path: '/directors/costing', group: DIRECTORS, director: true, keywords: 'shipment costing cost per mt charges expenses po lot invoice margin tentative costing bills vendor category', icon: Calculator },
  // Report exports: its own section — filtered datasets across every company, downloaded as Excel / PDF.
  { id: 'report-exports', label: 'Report exports', path: '/reports', group: 'Reports', perm: ['reports.export', 'view'], keywords: 'export excel pdf report invoices all companies company download spreadsheet print professional', icon: FileDown },
  // Planning (sections follow the order of this list: MIS, Planning, Sales, ...): orders, documents in, shipments tracked
  { id: 'buyer-pos', label: 'Buyer POs', path: '/buyer-pos', group: FLOW, perm: ['sales.proformaInvoices', 'view'], keywords: 'buyer po purchase order mayar upload lc letter of credit planning lots', icon: FileInput },
  { id: 'orders', label: 'Orders', path: '/planning/orders', group: FLOW, perm: ['sales.proformaInvoices', 'view'], keywords: 'order file po pi purchase contract buyer quantity lots lot pipeline checkpoints booking bl vessel planning', icon: FolderOpen },
  { id: 'invoice-docs', label: 'Invoice documents', path: '/planning/documents', group: FLOW, perm: ['sales.shipments', 'view'], keywords: 'documents invoice lot folder upload scan ocr read bl lading shipping bill phyto fumigation coo certificate checklist inbox to sort planning', icon: Inbox },
  { id: 'tracker', label: 'Shipment tracker', path: '/tracker', group: FLOW, perm: ['sales.shipments', 'view'], keywords: 'track sheet bl status eta vessel booking lc payment documents checklist lots planning', icon: Radar },
  ...DOC_LIST.filter((d) => !HIDDEN_DOCS.includes(d.key)).map((d) => ({
    id: `d-${d.key}`,
    label: d.plural,
    path: `/d/${d.key}`,
    group: 'Sales',
    perm: [d.module, 'view'] as [string, Action],
    keywords: `${d.label} ${d.short} sales document`,
    icon: DOC_ICONS[d.key] ?? FileText,
  })),
  { id: 'cert-sets', label: 'Certificate sets', path: '/certificate-sets', group: 'Sales', perm: ['sales.certificates', 'view'], keywords: 'certificates beneficiary certificate shipment advice email transmission weight annexure bill of exchange one pdf 12', icon: FileCheck2 },
  { id: 'shipments', label: 'Shipments', path: '/shipments', group: 'Sales', perm: ['sales.shipments', 'view'], keywords: 'lots order planning shipment charges gulf eu staging stage board checkpoints overdue', icon: Ship },
  { id: 'expenses', label: 'Expenses', path: '/expenses', group: 'Sales', perm: ['sales.expenses', 'view'], keywords: 'expenses charges costing cost bill bills vendor cha transport freight thc packaging bank gst shipment lot invoice po tentative cost per mt', icon: Wallet },
  { id: 'pi-reports', label: 'PI reports', path: '/reports/proforma', group: 'Sales', perm: ['sales.proformaInvoices', 'view'], keywords: 'proforma analysis field usage terms', icon: BarChart3 },
  // Buying side, apart from sales: what we order from suppliers and the bills they send
  { id: 'purchase-orders', label: 'Purchase orders', path: '/purchase-orders', group: PURCHASE, perm: ['sales.vendorPos', 'view'], keywords: 'purchase order supplier vendor miller packaging bags jute tags strips seals paddy rice buy', icon: ShoppingCart },
  { id: 'purchase-invoices', label: 'Purchase invoices', path: '/purchase-invoices', group: PURCHASE, perm: ['sales.purchaseInvoices', 'view'], keywords: 'purchase invoice supplier bill vendor payable gst mandi paddy packaging pay due', icon: ReceiptText },
  // Freight quotations: everything for asking, comparing and booking ocean freight, in one section
  { id: 'freight', label: 'Enquiries', path: '/freight', group: FREIGHT, perm: ['freight.quotations', 'view'], keywords: 'freight rate quote quotation shipping line email mail negotiation booking ocean carrier compare best enquiry', icon: MailSearch },
  { id: 'freight-new', label: 'New enquiry', path: '/freight/new', group: FREIGHT, perm: ['freight.quotations', 'create'], keywords: 'freight rate request quotation new ask shipping lines', icon: FilePlus2 },
  { id: 'mailbox', label: 'My mailbox', path: '/freight/mailbox', group: FREIGHT, perm: ['freight.quotations', 'view'], keywords: 'email smtp imap app password gmail outlook microsoft yahoo connect mail account', icon: Mail },
  ...FREIGHT_MASTERS.map((key) => {
    const e = entities.find((x) => x.key === key)!;
    return { id: `m-${key}`, label: e.plural, path: `/m/${key}`, group: FREIGHT, perm: [`master.${key}`, 'view'] as [string, Action], keywords: `${e.label} master freight quotation`, icon: key === 'freightContacts' ? Contact : FileText };
  }),
  ...MENU_ORDER.flatMap((menu) =>
    entities
      .filter((e) => e.menu === menu && !FREIGHT_MASTERS.includes(e.key) && !HIDDEN_MASTERS.includes(e.key))
      .map((e) => ({
        id: `m-${e.key}`,
        label: e.plural,
        path: `/m/${e.key}`,
        group: `Masters · ${menu}`,
        perm: [`master.${e.key}`, 'view'] as [string, Action],
        keywords: `${e.label} master ${e.table}`,
      })),
  ),
  { id: 'users', label: 'Users', path: '/admin/users', group: 'Administration', perm: ['admin.users', 'view'], keywords: 'staff login access', icon: UserCog },
  { id: 'roles', label: 'Roles & permissions', path: '/admin/roles', group: 'Administration', perm: ['admin.roles', 'view'], keywords: 'rbac rights', icon: ShieldCheck },
  { id: 'sharing', label: 'Data sharing', path: '/admin/sharing', group: 'Administration', perm: ['admin.sharing', 'view'], keywords: 'share companies policy', icon: Share2 },
  { id: 'numbering', label: 'Document numbering', path: '/admin/numbering', group: 'Administration', perm: ['admin.numbering', 'view'], keywords: 'series invoice number fy', icon: Hash },
  { id: 'recycle-bin', label: 'Recycle bin', path: '/recycle-bin', group: 'Administration', keywords: 'deleted trash restore undo bin removed', icon: Trash2 },
  { id: 'checkpoints', label: 'Shipment checkpoints', path: '/admin/checkpoints', group: 'Administration', perm: ['admin.pipeline', 'view'], keywords: 'staging stage pipeline checkpoint path sla due overdue', icon: ListChecks },
  { id: 'audit', label: 'Audit log', path: '/admin/audit', group: 'Administration', perm: ['admin.audit', 'view'], keywords: 'history changes who', icon: History },
];

/** Icon for each sidebar section (also used in the collapsed rail). */
export const GROUP_ICONS: Record<string, LucideIcon> = {
  General: House,
  MIS: LayoutDashboard,
  [DIRECTORS]: Landmark,
  Reports: FileDown,
  Sales: Receipt,
  [FLOW]: Workflow,
  [PURCHASE]: ShoppingCart,
  [FREIGHT]: MailSearch,
  'Masters · Company': Building2,
  'Masters · Parties': Users,
  'Masters · Products': Package,
  'Masters · Logistics': Ship,
  'Masters · Finance': Landmark,
  'Masters · General': ScrollText,
  Administration: Shield,
};

/** Short section names for the rail flyout and headings ("Masters · Parties" → "Parties"). */
export const groupLabel = (g: string) => g.replace(/^Masters · /, '');
