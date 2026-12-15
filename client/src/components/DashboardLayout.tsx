import { trpc } from "@/lib/trpc";
import { ALL_PERMISSIONS, canVisitAdminSection } from "@shared/permissions";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { useIsMobile } from "@/hooks/useMobile";
import {
  Archive,
  BadgePercent,
  BookOpen,
  Boxes,
  ClipboardList,
  Database,
  Edit3,
  History,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  PackageSearch,
  PanelLeft,
  Plug,
  Sparkles,
  Store,
  Tags,
  UsersRound,
} from "lucide-react";
import { CSSProperties, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { DashboardLayoutSkeleton } from "./DashboardLayoutSkeleton";
import { Button } from "./ui/button";
import "./adminTheme.css";

const menuGroups = [
  {
    label: "Работа",
    items: [
      { icon: LayoutDashboard, label: "Обзор", path: "/admin" },
      { icon: ClipboardList, label: "Заявки", path: "/admin/orders" },
      { icon: MessageSquare, label: "Запитвания", path: "/admin/enquiries" },
    ],
  },
  {
    label: "Каталог",
    items: [
      { icon: Boxes, label: "Артикули", path: "/admin/products" },
      { icon: PackageSearch, label: "Наличности", path: "/admin/inventory" },
      { icon: BadgePercent, label: "Промоции", path: "/admin/promotions" },
      { icon: Tags, label: "Категории", path: "/admin/categories" },
      { icon: BookOpen, label: "Брошури", path: "/admin/brochures" },
    ],
  },
  {
    label: "Съдържание",
    items: [
      { icon: Sparkles, label: "AI съдържание", path: "/admin/ai-content", adminOnly: true },
      { icon: Edit3, label: "Ръчно съдържание", path: "/admin/manual-content", adminOnly: true },
    ],
  },
  {
    label: "Интеграции",
    items: [{ icon: Plug, label: "Интеграции", path: "/admin/integrations" }],
  },
  {
    label: "Архив и достъп",
    items: [
      { icon: Archive, label: "Исторически поръчки", path: "/admin/legacy-orders" },
      { icon: History, label: "Активност", path: "/admin/activity" },
      { icon: UsersRound, label: "Потребители и роли", path: "/admin/users-roles" },
      { icon: Database, label: "База данни", path: "/admin/database", adminOnly: true },
    ],
  },
];
const menuItems = menuGroups.flatMap(group => group.items);
// Detail pages (/admin/requests/:id, /admin/enquiries/:id) keep their parent section highlighted.
const DETAIL_PARENTS: Record<string, string> = { requests: "/admin/orders", enquiries: "/admin/enquiries" };
const sectionPath = (location: string) => {
  const [, , section, id] = location.split("/");
  return id && DETAIL_PARENTS[section] ? DETAIL_PARENTS[section] : location;
};

const SIDEBAR_WIDTH_KEY = "sidebar-width";
const DEFAULT_WIDTH = 280;
const MIN_WIDTH = 200;
const MAX_WIDTH = 480;

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_WIDTH);
  const staffQuery = trpc.staff.me.useQuery(undefined, {
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  });
  const loading = staffQuery.isLoading;
  const user = staffQuery.data;

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
      if (saved >= MIN_WIDTH && saved <= MAX_WIDTH) setSidebarWidth(saved);
    } catch {}
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, sidebarWidth.toString());
    } catch {}
  }, [sidebarWidth]);

  if (loading) {
    return <DashboardLayoutSkeleton />;
  }

  if (!user) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="flex flex-col items-center gap-8 p-8 max-w-md w-full">
          <div className="flex flex-col items-center gap-6">
            <h1 className="text-2xl font-semibold tracking-tight text-center">
              Влезте в профила си
            </h1>
            <p className="text-sm text-muted-foreground text-center max-w-sm">
              Достъп получават само профилите, на които администратор е назначил
              служебна роля.
            </p>
          </div>
          <Button
            onClick={() => {
              window.location.href = "/account";
            }}
            size="lg"
            className="w-full shadow-lg hover:shadow-xl transition-all"
          >
            Вход в Joan.bg
          </Button>
        </div>
      </div>
    );
  }

  if (!user.canAccess) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-[#f0f1ed] p-6">
        <div className="max-w-md rounded-[10px] border border-[#dcdfd8] bg-white p-8">
          <p className="text-xs font-bold tracking-[0.16em] text-[#d71920] uppercase">
            ЖОАН · ОПЕРАТИВЕН ДОСТЪП
          </p>
          <h1 className="mt-3 text-2xl font-semibold tracking-tight text-[#1e262c]">
            Нямате права за администрация.
          </h1>
          <p className="mt-3 text-sm leading-6 text-[#5f696d]">
            Вашият профил няма служебни права. Администраторът може да ви
            назначи роля от „Потребители и роли“.
          </p>
          <Button
            onClick={() => {
              window.location.href = "/";
            }}
            className="mt-6 bg-[#d71920] hover:bg-[#aa1017]"
          >
            Към публичния каталог
          </Button>
        </div>
      </div>
    );
  }

  return (
    <SidebarProvider
      className="admin-app"
      style={
        {
          "--sidebar-width": `${sidebarWidth}px`,
        } as CSSProperties
      }
    >
      <DashboardLayoutContent setSidebarWidth={setSidebarWidth}>
        {children}
      </DashboardLayoutContent>
    </SidebarProvider>
  );
}

type DashboardLayoutContentProps = {
  children: React.ReactNode;
  setSidebarWidth: (width: number) => void;
};

function DashboardLayoutContent({
  children,
  setSidebarWidth,
}: DashboardLayoutContentProps) {
  const staffQuery = trpc.staff.me.useQuery();
  const user = staffQuery.data;
  const utils = trpc.useUtils();
  const customerLogout = trpc.customer.logout.useMutation();
  const logout = async () => {
    await customerLogout.mutateAsync();
    await Promise.all([
      utils.staff.me.invalidate(),
      utils.customer.me.invalidate(),
    ]);
    setLocation("/account");
  };
  const [location, setLocation] = useLocation();
  const { state, toggleSidebar, setOpenMobile } = useSidebar();
  const isCollapsed = state === "collapsed";
  const [isResizing, setIsResizing] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const isAdministrator = user?.role.slug === "admin";
  const effectivePermissions = user?.role.slug === "admin" ? ALL_PERMISSIONS : (user?.permissions ?? []);
  const visibleMenuItems = menuItems.filter(item =>
    (!item.adminOnly || isAdministrator) && canVisitAdminSection(effectivePermissions, item.path)
  );
  const currentPath = sectionPath(location);
  const activeMenuItem = visibleMenuItems.find(item => item.path === currentPath);
  const visibleGroups = menuGroups
    .map(group => ({ ...group, items: group.items.filter(item => visibleMenuItems.includes(item)) }))
    .filter(group => group.items.length);
  const isMobile = useIsMobile();

  useEffect(() => {
    if (isCollapsed) {
      setIsResizing(false);
    }
  }, [isCollapsed]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing) return;

      const sidebarLeft = sidebarRef.current?.getBoundingClientRect().left ?? 0;
      const newWidth = e.clientX - sidebarLeft;
      if (newWidth >= MIN_WIDTH && newWidth <= MAX_WIDTH) {
        setSidebarWidth(newWidth);
      }
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    if (isResizing) {
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    }

    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [isResizing, setSidebarWidth]);

  return (
    <>
      <div className="relative" ref={sidebarRef}>
        <Sidebar
          collapsible="icon"
          className="admin-sidebar border-r-0"
          disableTransition={isResizing}
        >
          <SidebarHeader className="admin-sidebar-head">
            {!isCollapsed ? (
              <a href="/admin" className="admin-sidebar-brand" aria-label="Жоан — администрация, начало">
                <img
                  src="/media/joan-existing-logo_61725b9d.webp"
                  alt=""
                  className="admin-sidebar-logo"
                />
                <span className="admin-sidebar-title">Администрация</span>
              </a>
            ) : null}
            <button
              type="button"
              onClick={toggleSidebar}
              className="admin-sidebar-toggle"
              aria-label={isCollapsed ? "Разгъни менюто" : "Свий менюто"}
            >
              <PanelLeft className="h-4 w-4" />
            </button>
          </SidebarHeader>

          <SidebarContent className="admin-sidebar-nav">
            {visibleGroups.map(group => (
              <SidebarGroup key={group.label} className="admin-nav-group">
                <SidebarGroupLabel className="admin-nav-label">{group.label}</SidebarGroupLabel>
                <SidebarMenu>
                  {group.items.map(item => (
                    <SidebarMenuItem key={item.path}>
                      <SidebarMenuButton
                        isActive={currentPath === item.path}
                        onClick={() => {
                          setLocation(item.path);
                          setOpenMobile(false);
                        }}
                        tooltip={item.label}
                        className="admin-nav-link"
                      >
                        <item.icon className="h-4 w-4" />
                        <span>{item.label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroup>
            ))}
          </SidebarContent>

          <SidebarFooter className="admin-sidebar-foot">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" className="admin-user-chip" aria-label={`Профил: ${user?.name || "служител"}. Отвори меню`}>
                  <span className="admin-user-avatar" aria-hidden="true">
                    {user?.name?.charAt(0).toUpperCase() || "?"}
                  </span>
                  <span className="admin-user-text">
                    <b>{user?.name || "-"}</b>
                    <small>{user?.role.name ?? "Служебен достъп"}</small>
                  </span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top" className="w-56">
                <DropdownMenuLabel className="admin-user-menu-label">
                  {user?.email || user?.name || "-"}
                </DropdownMenuLabel>
                <DropdownMenuItem
                  onClick={() => {
                    window.location.href = "/";
                  }}
                  className="cursor-pointer"
                >
                  <Store className="mr-2 h-4 w-4" />
                  <span>Към магазина</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={logout}
                  className="cursor-pointer text-destructive focus:text-destructive"
                >
                  <LogOut className="mr-2 h-4 w-4" />
                  <span>Изход</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarFooter>
        </Sidebar>
        <div
          className={`absolute top-0 right-0 w-1 h-full cursor-col-resize hover:bg-primary/20 transition-colors ${isCollapsed ? "hidden" : ""}`}
          onMouseDown={() => {
            if (isCollapsed) return;
            setIsResizing(true);
          }}
          style={{ zIndex: 50 }}
        />
      </div>

      <SidebarInset className="admin-inset">
        {isMobile && (
          <div className="admin-mobile-bar">
            <SidebarTrigger className="admin-mobile-trigger" aria-label="Отвори менюто" />
            <img
              src="/media/joan-existing-logo_61725b9d.webp"
              alt="Жоан"
              className="admin-mobile-logo"
            />
            <span className="admin-mobile-title">{activeMenuItem?.label ?? "Администрация"}</span>
          </div>
        )}
        <main className="admin-main">{children}</main>
      </SidebarInset>
    </>
  );
}
