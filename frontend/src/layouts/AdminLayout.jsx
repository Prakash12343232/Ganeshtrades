import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useState, useEffect, Suspense } from 'react';
import { getNotifications } from '../services/api';
import { FiHome, FiPackage, FiUsers, FiDollarSign, FiBarChart2, FiBox, FiLogOut, FiMenu, FiArrowLeft, FiBell, FiTruck, FiBookOpen, FiFileText, FiDatabase, FiMap, FiShoppingBag, FiStar, FiCpu, FiUploadCloud, FiInbox } from 'react-icons/fi';
import logoIcon from '../assets/logo-icon.png';
import AiBusinessAssistant from '../components/admin/AiBusinessAssistant';
import DataImportWizard from '../components/admin/DataImportWizard';
import ThemeToggle from '../components/common/ThemeToggle';
import PageTransition from '../components/common/PageTransition';
import { DashboardSkeleton } from '../components/common/Skeleton';

export default function AdminLayout() {
  const { user, logout } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [unreadNotifs, setUnreadNotifs] = useState(0);
  const [isAiOpen, setIsAiOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [importType, setImportType] = useState('products');
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    getNotifications({ limit: 1 })
      .then(res => setUnreadNotifs(res.data.unreadCount || 0))
      .catch(() => {});
  }, [location.pathname]);

  const menuItems = [
    { path: '/admin', label: 'Dashboard', icon: <FiHome />, exact: true },
    { path: '/admin/orders', label: 'Orders', icon: <FiShoppingBag /> },
    { path: '/admin/deliveries', label: 'Deliveries', icon: <FiTruck /> },
    { path: '/admin/staff', label: 'Staff & Partners', icon: <FiUsers /> },
    { path: '/admin/products', label: 'Products', icon: <FiPackage /> },
    { path: '/admin/inventory', label: 'Inventory', icon: <FiBox /> },
    { path: '/admin/bill-scanner', label: 'AI Bill Scanner', icon: <FiUploadCloud /> },
    { path: '/admin/product-requests', label: 'Product Requests', icon: <FiInbox /> },
    { path: '/admin/reviews', label: 'Reviews', icon: <FiStar /> },
    { path: '/admin/notifications', label: 'Notifications', icon: <FiBell /> },
    { path: '/admin/customers', label: 'Customers', icon: <FiUsers /> },
    { path: '/admin/credit', label: 'Credit (Khata)', icon: <FiBookOpen /> },
    { path: '/admin/suppliers', label: 'Suppliers & POs', icon: <FiPackage /> },
    { path: '/admin/expenses', label: 'Expenses', icon: <FiFileText /> },
    { path: '/admin/payments', label: 'Payments', icon: <FiDollarSign /> },
    { path: '/admin/reports', label: 'Reports', icon: <FiBarChart2 /> },
    { path: '/admin/coverage', label: 'Delivery Coverage', icon: <FiMap /> },
  ];

  if (user?.role === 'admin') {
    menuItems.push({ path: '/admin/grahak', label: 'GRAHAK AI', icon: <FiCpu /> });
    menuItems.push({ path: '/admin/backups', label: 'Database Backups', icon: <FiDatabase /> });
  }

  if (user?.role === 'manager') {
    menuItems.push({ path: '/manager', label: 'Management', icon: <FiBarChart2 /> });
  }

  const isActive = (path, exact) => exact ? location.pathname === path : location.pathname.startsWith(path);

  return (
    <div className="admin-shell min-h-screen bg-navy-950 text-slate-100 flex">
      {/* Sidebar */}
      <aside className={`fixed inset-y-0 left-0 z-50 w-64 bg-gradient-to-b from-navy-900 via-navy-950 to-navy-950 border-r border-navy-800 text-white transform transition-transform duration-300 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0 lg:static lg:inset-0 flex flex-col justify-between`}>
        <div>
          <div className="flex items-center gap-3 px-6 py-5 border-b border-navy-800">
            <img
              src={logoIcon}
              alt="Ganesh Trades Logo"
              width={44}
              height={44}
              className="w-11 h-11 object-contain drop-shadow-[0_4px_12px_rgba(16,185,129,0.35)] flex-shrink-0"
            />
            <div>
              <h1 className="font-extrabold text-base text-white leading-tight tracking-tight">Ganesh Trades</h1>
              <p className="text-xs text-mint-400 font-medium capitalize">{user?.role} Panel</p>
            </div>
          </div>

          <nav className="mt-4 px-3 space-y-1 max-h-[calc(100vh-160px)] overflow-y-auto scrollbar-hide">
            {menuItems.map(item => (
              <Link key={item.path} to={item.path} onClick={() => setSidebarOpen(false)}
                className={`flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all ${isActive(item.path, item.exact) ? 'bg-mint-500 text-navy-950 shadow-lg shadow-mint-500/20 font-bold' : 'text-slate-300 hover:bg-navy-800 hover:text-mint-400'}`}>
                <span className="text-lg">{item.icon}</span> {item.label}
              </Link>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t border-navy-800">
          <Link to="/" className="flex items-center gap-3 px-4 py-2 text-slate-300 hover:text-mint-400 text-sm rounded-lg hover:bg-navy-800 transition-all mb-2">
            <FiArrowLeft /> Back to Shop
          </Link>
          <button onClick={() => { logout(); navigate('/login'); }} className="flex items-center gap-3 px-4 py-2 text-rose-400 hover:text-rose-300 text-sm rounded-lg hover:bg-navy-800 transition-all w-full text-left font-medium">
            <FiLogOut /> Logout
          </button>
        </div>
      </aside>

      {/* Overlay */}
      {sidebarOpen && <div className="fixed inset-0 bg-navy-950/80 backdrop-blur-sm z-40 lg:hidden" onClick={() => setSidebarOpen(false)} />}

      {/* Main */}
      <div className="flex-1 flex flex-col min-h-screen min-w-0">
        <header className="sticky top-0 z-30 bg-navy-900/90 backdrop-blur-lg border-b border-navy-800 px-4 sm:px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4 min-w-0">
              <button onClick={() => setSidebarOpen(true)} aria-label="Open menu" className="lg:hidden p-2 text-slate-300 hover:text-mint-400">
                <FiMenu className="w-5 h-5" />
              </button>
              <h2 className="text-lg font-bold text-white truncate">
                {menuItems.find(m => isActive(m.path, m.exact))?.label || 'Dashboard'}
              </h2>
            </div>
            <div className="flex items-center gap-2 sm:gap-3">
              <ThemeToggle />
              <button
                type="button"
                onClick={() => {
                  setImportType('products');
                  setIsImportOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-navy-850 hover:bg-navy-800 text-slate-300 hover:text-white border border-navy-700 rounded-xl text-xs font-semibold transition-all"
                title="Excel/CSV Bulk Import"
              >
                <FiUploadCloud className="w-4 h-4 text-mint-400" />
                <span className="hidden sm:inline">Bulk Import</span>
              </button>

              <button
                type="button"
                onClick={() => setIsAiOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-mint-500/20 to-emerald-500/20 hover:from-mint-500/30 hover:to-emerald-500/30 text-mint-300 border border-mint-500/40 rounded-xl text-xs font-bold transition-all shadow-sm shadow-mint-500/10"
                title="Ganesh AI Business Assistant"
              >
                <FiCpu className="w-4 h-4 text-mint-400 animate-pulse" />
                <span className="hidden md:inline">Ganesh AI</span>
              </button>

              <Link to="/admin/notifications" aria-label="Notifications" className="p-2 text-slate-300 hover:text-mint-400 relative">
                <FiBell className="w-5 h-5" />
                {unreadNotifs > 0 && (
                  <span className="absolute top-1 right-1 w-2.5 h-2.5 bg-mint-400 rounded-full animate-pulse shadow-sm shadow-mint-400"></span>
                )}
              </Link>
              <div className="flex items-center gap-2 px-3 py-1.5 bg-navy-950 border border-navy-800 rounded-xl">
                <div className="w-8 h-8 bg-mint-500 text-navy-950 rounded-lg flex items-center justify-center text-navy-950 text-sm font-extrabold">
                  {user?.name?.[0]}
                </div>
                <span className="hidden sm:block text-sm font-semibold text-mint-300">{user?.name}</span>
              </div>
            </div>
          </div>
        </header>

        <main className="admin-main flex-1 p-4 sm:p-6 bg-navy-950 min-w-0">
          <Suspense fallback={<DashboardSkeleton />}>
            <PageTransition>
              <Outlet />
            </PageTransition>
          </Suspense>
        </main>

        {/* Floating Quick AI Button */}
        <button
          onClick={() => setIsAiOpen(true)}
          className="fixed bottom-5 right-5 z-40 p-3.5 bg-gradient-to-r from-mint-500 to-emerald-500 text-navy-950 rounded-2xl shadow-xl shadow-mint-500/25 hover:scale-105 active:scale-95 transition-all flex items-center gap-2 font-bold text-xs"
          title="Open Ganesh AI Business Assistant"
        >
          <FiCpu className="w-5 h-5" />
          <span className="hidden sm:inline">Ask AI Assistant</span>
        </button>

        {/* Global Modals */}
        <AiBusinessAssistant
          isOpen={isAiOpen}
          onClose={() => setIsAiOpen(false)}
        />

        <DataImportWizard
          isOpen={isImportOpen}
          onClose={() => setIsImportOpen(false)}
          initialType={importType}
          onImportSuccess={() => {
            // Can trigger a custom event or router refresh
            window.dispatchEvent(new CustomEvent('gt_data_imported', { detail: { type: importType } }));
          }}
        />
      </div>
    </div>
  );
}
