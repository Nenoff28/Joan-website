import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { Route, Switch, useLocation } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import { LanguageProvider } from "./contexts/LanguageContext";
import { useLanguage } from "./contexts/LanguageContext";
import { FavoritesProvider } from "./contexts/FavoritesContext";
import { CartProvider } from "./contexts/CartContext";
import Home from "./pages/Home";
import Category, { AllProducts } from "./pages/Category";
import Product from "./pages/Product";
import About from "./pages/About";
import Contact from "./pages/Contact";
import Delivery from "./pages/Delivery";
import Terms from "./pages/Terms";
import FAQ from "./pages/FAQ";
import Returns from "./pages/Returns";
import Privacy from "./pages/Privacy";
import NotFound from "./pages/NotFound";
import Checkout from "./pages/Checkout";
import Favorites from "./pages/Favorites";
import CustomerAccount from "./pages/CustomerAccount";

const Admin = lazy(() => import("./pages/Admin"));
const AdminOrderDetail = lazy(() => import("./pages/AdminOrderDetail"));
const AdminContactEnquiryDetail = lazy(() => import("./pages/AdminContactEnquiryDetail"));

// Gated admin pages are client-rendered: renderToString must never enter a lazy
// boundary on the server. The initial client render matches this same shell.
function AdminClientRoute() {
  const [ready, setReady] = useState(false);
  const { language } = useLanguage();
  useEffect(() => { setReady(true); }, []);
  if (!ready) return <main className="page-frame"><p className="py-12 text-sm text-slate-600">{language === "en" ? "Loading…" : "Зареждане…"}</p></main>;
  return <Admin />;
}

function AdminOrderDetailClientRoute() {
  const [ready, setReady] = useState(false);
  const { language } = useLanguage();
  useEffect(() => { setReady(true); }, []);
  if (!ready) return <main className="page-frame"><p className="py-12 text-sm text-slate-600">{language === "en" ? "Loading…" : "Зареждане…"}</p></main>;
  return <AdminOrderDetail />;
}

function AdminContactEnquiryDetailClientRoute() {
  const [ready, setReady] = useState(false);
  const { language } = useLanguage();
  useEffect(() => { setReady(true); }, []);
  if (!ready) return <main className="page-frame"><p className="py-12 text-sm text-slate-600">{language === "en" ? "Loading…" : "Зареждане…"}</p></main>;
  return <AdminContactEnquiryDetail />;
}

const scrollKey = () => `joan-scroll:${window.location.pathname}${window.location.search}`;
let cameFromHistory = false;
let restoringScroll = false;
// Registered at import time, before wouter subscribes: wouter re-renders in a microtask right after its own
// popstate listener, so a listener added later would run after the route effect has already scrolled to the top.
if (typeof window !== "undefined") window.addEventListener("popstate", () => { cameFromHistory = true; });

function ScrollToTop() {
  const [location] = useLocation();

  // Remember the position per URL so Back from a product returns to the same place in the list.
  useEffect(() => {
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    let frame = 0;
    const save = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (restoringScroll) return;
        try { sessionStorage.setItem(scrollKey(), String(Math.round(window.scrollY))); } catch { /* storage full or blocked */ }
      });
    };
    window.addEventListener("scroll", save, { passive: true });
    return () => {
      window.removeEventListener("scroll", save);
      window.cancelAnimationFrame(frame);
    };
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const previousScrollBehavior = root.style.scrollBehavior;
    root.style.scrollBehavior = "auto";
    let frame = 0;
    let faqAnchorFrame = 0;
    if (cameFromHistory) {
      cameFromHistory = false;
      let target = 0;
      try { target = Number(sessionStorage.getItem(scrollKey())) || 0; } catch { /* storage blocked */ }
      // The list loads asynchronously: keep trying until the page is tall enough, for at most 2 s.
      restoringScroll = true;
      const started = performance.now();
      const restore = () => {
        window.scrollTo(0, target);
        if (Math.abs(window.scrollY - target) < 2 || performance.now() - started > 2000) { restoringScroll = false; return; }
        frame = window.requestAnimationFrame(restore);
      };
      restore();
    } else {
      window.scrollTo(0, 0);
      frame = window.requestAnimationFrame(() => window.scrollTo(0, 0));
      faqAnchorFrame = window.requestAnimationFrame(() => {
        const anchorId = decodeURIComponent(window.location.hash.replace(/^#/, ""));
        if (anchorId) document.getElementById(anchorId)?.scrollIntoView({ behavior: "auto", block: "start" });
      });
    }

    return () => {
      window.cancelAnimationFrame(frame);
      window.cancelAnimationFrame(faqAnchorFrame);
      restoringScroll = false;
      root.style.scrollBehavior = previousScrollBehavior;
    };
  }, [location]);

  return null;
}

function AppRoutes() {
  const { language } = useLanguage();
  return (
    <Suspense fallback={<main className="page-frame"><p className="py-12 text-sm text-slate-600">{language === "en" ? "Loading…" : "Зареждане…"}</p></main>}>
      <Switch>
        <Route path="/" component={Home} />
        <Route path={"/products"} component={AllProducts} />
        <Route path="/category/:slug" component={Category} />
        <Route path="/product/:slug" component={Product} />
        <Route path="/about" component={About} />
        <Route path="/contact" component={Contact} />
        <Route path="/delivery" component={Delivery} />
        <Route path="/terms" component={Terms} />
        <Route path="/privacy" component={Privacy} />
        <Route path={"/faq"} component={FAQ} />
        <Route path="/checkout" component={Checkout} />
        <Route path="/favorites" component={Favorites} />
        <Route path={"/returns"} component={Returns} />
        <Route path="/account" component={CustomerAccount} />
        <Route path="/admin/requests/:id" component={AdminOrderDetailClientRoute} />
        <Route path="/admin/enquiries/:id" component={AdminContactEnquiryDetailClientRoute} />
        <Route path={"/admin/:section"} component={AdminClientRoute} />
        <Route path="/admin" component={AdminClientRoute} />
        <Route path="/404" component={NotFound} />
        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

export function AppContent() {
  const [isHydrated, setIsHydrated] = useState(false);

  useEffect(() => {
    setIsHydrated(true);
  }, []);

  return (
    <>
      {isHydrated ? <ScrollToTop /> : null}
      <AppRoutes />
    </>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <LanguageProvider>
          <CartProvider>
            <FavoritesProvider>
              <TooltipProvider>
                {/* Top-center: bottom-right toasts covered admin save buttons and swallowed the next click. */}
                <Toaster position="top-center" />
                <AppContent />
              </TooltipProvider>
            </FavoritesProvider>
          </CartProvider>
        </LanguageProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
