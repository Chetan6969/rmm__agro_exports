import { createBrowserRouter, Navigate, RouterProvider, useLocation, useParams } from 'react-router';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import { useSession } from './lib/session';
import { AuditPage } from './pages/admin/AuditPage';
import { CheckpointsPage } from './pages/admin/CheckpointsPage';
import { NumberingPage } from './pages/admin/NumberingPage';
import { RolesPage } from './pages/admin/RolesPage';
import { SharingPage } from './pages/admin/SharingPage';
import { UserFormPage, UsersPage } from './pages/admin/UsersPage';
import { DashboardPage } from './pages/DashboardPage';
import { InboxReviewPage } from './pages/flow/InboxReviewPage';
import { OrderFilePage } from './pages/flow/OrderFilePage';
import { InvoiceDocumentsPage, LotDocumentsPage } from './pages/flow/InvoiceDocumentsPage';
import { LotPage } from './pages/flow/LotPage';
import { CertificateSetListPage, CertificateSetPage } from './pages/certificates/CertificateSetPage';
import { BuyerPoListPage } from './pages/buyerpo/BuyerPoListPage';
import { BuyerPoPage } from './pages/buyerpo/BuyerPoPage';
import { BuyerPoReviewPage } from './pages/buyerpo/BuyerPoReviewPage';
import { BuyerPoPlanPage } from './pages/buyerpo/BuyerPoPlanPage';
import { BuyerPoPackagingPage } from './pages/buyerpo/BuyerPoPackagingPage';
import { BuyerPoLotsPage } from './pages/buyerpo/BuyerPoLotsPage';
import { OrderListPage } from './pages/flow/OrdersPage';
import { TrackerPage } from './pages/flow/TrackerPage';
import { VendorPosPage } from './pages/flow/VendorPosPage';
import { FreightDetailPage } from './pages/freight/FreightDetailPage';
import { FreightListPage, FreightNewPage } from './pages/freight/FreightListPage';
import { MailboxPage } from './pages/freight/MailboxPage';
import { DocumentFormPage } from './pages/DocumentFormPage';
import { DocumentListPage } from './pages/DocumentListPage';
import { HomePage } from './pages/HomePage';
import { ChangePasswordPage, LoginPage } from './pages/LoginPage';
import { MasterFormPage } from './pages/MasterFormPage';
import { MasterListPage } from './pages/MasterListPage';
import { DirectorsPage } from './pages/directors/DirectorsPage';
import { HedgingPage } from './pages/directors/HedgingPage';
import { InterestPage } from './pages/directors/InterestPage';
import { CostingPage } from './pages/directors/CostingPage';
import { BuyersPage } from './pages/mis/BuyersPage';
import { DocumentationPage } from './pages/mis/DocumentationPage';
import { FinancialPage } from './pages/mis/FinancialPage';
import { LogisticsPage } from './pages/mis/LogisticsPage';
import { OrdersPage } from './pages/mis/OrdersPage';
import { PurchaseInvoicesPage } from './pages/flow/PurchaseInvoicesPage';
import { ProductsPage } from './pages/mis/ProductsPage';
import { ReportsPage } from './pages/mis/ReportsPage';
import { TradePage } from './pages/mis/TradePage';
import { OrderPlanningPage } from './pages/OrderPlanningPage';
import { ProformaReportsPage } from './pages/ProformaReportsPage';
import { ReportExportPage } from './pages/reports/ReportExportPage';
import { RecycleBinPage } from './pages/RecycleBinPage';
import { ShipmentsPage } from './pages/ShipmentsPage';
import { ExpensesPage } from './pages/expenses/ExpensesPage';

const NotFound = () => <div className="p-6 text-slate-500">Page not found. Press Ctrl+K to find a screen.</div>;

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/mis', element: <DashboardPage /> },
      { path: '/mis/trade', element: <TradePage /> },
      { path: '/mis/buyers', element: <BuyersPage /> },
      { path: '/mis/orders', element: <OrdersPage /> },
      { path: '/mis/logistics', element: <LogisticsPage /> },
      { path: '/mis/financial', element: <FinancialPage /> },
      { path: '/mis/products', element: <ProductsPage /> },
      { path: '/mis/documentation', element: <DocumentationPage /> },
      { path: '/mis/reports', element: <ReportsPage /> },
      { path: '/directors', element: <DirectorsPage /> },
      { path: '/directors/hedging', element: <HedgingPage /> },
      { path: '/directors/interest', element: <InterestPage /> },
      { path: '/directors/costing', element: <CostingPage /> },
      { path: '/reports', element: <ReportExportPage /> },
      { path: '/shipments', element: <ShipmentsPage /> },
      { path: '/expenses', element: <ExpensesPage /> },
      // Planning: Buyer POs · Orders (→ lots → lot) · Invoice documents · Shipment tracker
      { path: '/planning/orders', element: <OrderListPage /> },
      { path: '/planning/orders/:id', element: <OrderFilePage /> },
      { path: '/planning/orders/:id/lots/:lotId', element: <LotPage /> },
      { path: '/planning/documents', element: <InvoiceDocumentsPage /> },
      { path: '/planning/documents/:lotId', element: <LotDocumentsPage /> },
      // all the certificates of a commercial invoice, as one PDF
      { path: '/certificate-sets', element: <CertificateSetListPage /> },
      { path: '/certificate-sets/:id', element: <CertificateSetPage /> },
      // the old Order files and Document inbox addresses lead to their new places
      { path: '/orders', element: <Navigate to="/planning/orders" replace /> },
      { path: '/orders/:id', element: <OldOrderLink /> },
      { path: '/buyer-pos', element: <BuyerPoListPage /> },
      { path: '/buyer-pos/review/:intakeId', element: <BuyerPoReviewPage /> },
      { path: '/buyer-pos/:id', element: <BuyerPoPage /> },
      { path: '/buyer-pos/:id/plan', element: <BuyerPoPlanPage /> },
      { path: '/buyer-pos/:id/packaging', element: <BuyerPoPackagingPage /> },
      { path: '/buyer-pos/:id/lots', element: <BuyerPoLotsPage /> },
      { path: '/inbox', element: <OldInboxLink /> },
      { path: '/inbox/:id', element: <InboxReviewPage /> },
      { path: '/tracker', element: <TrackerPage /> },
      { path: '/purchase-orders', element: <VendorPosPage /> },
      { path: '/purchase-invoices', element: <PurchaseInvoicesPage /> },
      { path: '/freight', element: <FreightListPage /> },
      { path: '/freight/new', element: <FreightNewPage /> },
      { path: '/freight/mailbox', element: <MailboxPage /> },
      { path: '/freight/:id', element: <FreightDetailPage /> },
      { path: '/plan/:piId', element: <OrderPlanningPage /> },
      { path: '/d/:doc', element: <DocumentListPage /> },
      { path: '/d/:doc/:id', element: <DocumentFormPage /> },
      { path: '/reports/proforma', element: <ProformaReportsPage /> },
      { path: '/m/:entity', element: <MasterListPage /> },
      { path: '/m/:entity/:id', element: <MasterFormPage /> },
      { path: '/admin/users', element: <UsersPage /> },
      { path: '/admin/users/:id', element: <UserFormPage /> },
      { path: '/admin/roles', element: <RolesPage /> },
      { path: '/admin/sharing', element: <SharingPage /> },
      { path: '/admin/numbering', element: <NumberingPage /> },
      { path: '/admin/audit', element: <AuditPage /> },
      { path: '/admin/checkpoints', element: <CheckpointsPage /> },
      { path: '/recycle-bin', element: <RecycleBinPage /> },
      { path: '*', element: <NotFound /> },
    ],
  },
]);

export function App() {
  const { session, loading, offline } = useSession();
  if (offline) return <Spinner label="Cannot reach the server. Retrying…" />;
  if (loading) return <Spinner label="Starting…" />;
  if (!session) return <LoginPage />;
  if (session.mustChangePassword) return <ChangePasswordPage forced />;
  return <RouterProvider router={router} />;
}

/** /orders/:id?tab=… (old Order files links) → the order in Planning → Orders. */
function OldOrderLink() {
  const { id = '' } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/planning/orders/${id}${search}`} replace />;
}

/** /inbox (old Document inbox links) → Invoice documents → To sort, with the same filters. */
function OldInboxLink() {
  const { search } = useLocation();
  const p = new URLSearchParams(search);
  p.set('tab', 'sort');
  return <Navigate to={`/planning/documents?${p.toString()}`} replace />;
}
