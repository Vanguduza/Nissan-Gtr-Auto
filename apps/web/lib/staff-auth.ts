import { safeAuthNextPath } from "./auth-next";
import type { StaffRole, SupabaseClient } from "@gtr/supabase-client";
import type { StorefrontResult } from "@/lib/customer-storefront";

export type { StaffRole };

export type StaffContext = {
  userId: string;
  isStaff: boolean;
  roles: StaffRole[];
  /**
   * Organogram `hr_roles.module_access` module ids (e.g. `finance`, `warehouse`).
   * `null` = not loaded / empty → fall back to staff_roles-only nav filter.
   * Admins bypass module gating.
   */
  moduleAccess: string[] | null;
  /** Force password change before staff surfaces (Batch 1 §2.5). */
  mustChangePassword: boolean;
  /** POS manager (approver, `is_pos_approver`). Unset = treated as approver (older callers). */
  isApprover?: boolean;
};

/**
 * Pages where these roles also need to be a POS manager (approver): the server refuses them otherwise,
 * so a plain cashier is not shown a link that only leads to "manager required".
 */
export const APPROVER_ONLY_FOR: Record<string, StaffRole[]> = {
  "/staff/dashboard": ["sales"],
  "/staff/exceptions": ["sales"],
  "/staff/restock": ["sales"],
};

/** False when the only roles that open [path] are ones that need approver status the user lacks. */
export function approverAllows(roles: readonly StaffRole[], isApprover: boolean | undefined, path: string): boolean {
  const limited = APPROVER_ONLY_FOR[path.split("?")[0] || path];
  if (!limited || isApprover !== false || roles.includes("admin")) return true;
  const access = pathAccessFor(path);
  if (access.kind !== "roles") return true;
  return access.roles.some((r) => roles.includes(r) && !limited.includes(r));
}

/** Nav + gate matrix — mirrors plan `2026-07-25-web-management-parity-rbac`. */
export type StaffNavItem = {
  href: string;
  label: string;
  exact?: boolean;
  /** `"any"` = any authenticated staff (`is_staff`). */
  roles: StaffRole[] | "any";
};

/** Leaf under a module (route or `?tab=` deep link). */
export type StaffNavLeaf = StaffNavItem & {
  /** When set, leaf is active only if `?tab=` matches (or default when absent). */
  tab?: string;
  /** Prefix paths that should not activate this leaf (e.g. RFQ list vs new). */
  excludePathPrefix?: string;
};

export type StaffNavModule = {
  id: string;
  label: string;
  /** Default entry when opening the module from hub / group header. */
  href: string;
  /** `"any"` = any authenticated staff (`is_staff`). */
  roles: StaffRole[] | "any";
  /** Default `?tab=` when path matches and URL has no tab (e.g. finance). */
  defaultTab?: string;
  children: StaffNavLeaf[];
};

export type StaffNavEntry =
  | ({ kind: "link" } & StaffNavItem)
  | ({ kind: "module" } & StaffNavModule);

/**
 * Hierarchical staff IA — sidebar modules expand to subfeatures.
 * Flattened `STAFF_NAV_ITEMS` stays for gates / hub href filters.
 */
export const STAFF_NAV_TREE: StaffNavEntry[] = [
  { kind: "link", href: "/staff", label: "Overview", exact: true, roles: "any" },
  { kind: "link", href: "/staff/account", label: "My Account", exact: true, roles: "any" },
  {
    kind: "link",
    href: "/staff/dashboard",
    label: "Today",
    roles: ["admin", "finance", "sales"],
  },
  {
    kind: "link",
    href: "/staff/exceptions",
    label: "Exceptions",
    roles: ["admin", "finance", "sales"],
  },
  {
    kind: "link",
    href: "/staff/restock",
    label: "Restock",
    roles: ["admin", "finance", "warehouse", "sales"],
  },
  {
    kind: "link",
    href: "/staff/approvals",
    label: "Approvals",
    roles: ["admin", "finance", "sales", "dispatcher", "warehouse"],
  },
  {
    kind: "module",
    id: "pos",
    label: "POS",
    href: "/staff/pos",
    roles: ["admin", "warehouse", "sales"],
    children: [
      {
        href: "/staff/pos",
        label: "Counter POS",
        exact: true,
        roles: ["admin", "warehouse", "sales"],
      },
      {
        href: "/staff/pos/prep",
        label: "Online prep",
        exact: true,
        roles: ["admin", "warehouse", "sales"],
      },
    ],
  },
  {
    kind: "module",
    id: "warehouse",
    label: "Warehouse",
    href: "/staff/warehouse",
    roles: ["admin", "warehouse"],
    children: [
      {
        href: "/staff/warehouse",
        label: "Overview",
        exact: true,
        roles: ["admin", "warehouse"],
      },
      {
        href: "/staff/warehouse/receive",
        label: "Receive",
        roles: ["admin", "warehouse"],
      },
      {
        href: "/staff/warehouse/master-stock",
        label: "Master stock",
        roles: ["admin", "warehouse", "sales", "finance"],
      },
      {
        href: "/staff/warehouse/transfers",
        label: "Transfers (Shop ↔ Warehouse)",
        roles: ["admin", "warehouse"],
      },
      {
        href: "/staff/warehouse/cycle-count",
        label: "Cycle count",
        roles: ["admin", "warehouse"],
      },
      {
        href: "/staff/warehouse/bins",
        label: "Bins",
        roles: ["admin", "warehouse"],
      },
      {
        href: "/staff/warehouse/consignment",
        label: "Consignment",
        roles: ["admin", "warehouse"],
      },
      {
        href: "/staff/warehouse/insights",
        label: "AI insights",
        roles: ["admin", "warehouse", "finance"],
      },
    ],
  },
  {
    kind: "module",
    id: "finance",
    label: "Finance",
    href: "/staff/finance",
    roles: ["admin", "finance"],
    children: [
      {
        href: "/staff/finance?tab=accounts",
        label: "Online sales",
        tab: "accounts",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=petty-cash",
        label: "Petty cash",
        tab: "petty-cash",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=cash-sales",
        label: "Cash",
        tab: "cash-sales",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=contipay",
        label: "ContiPay",
        tab: "contipay",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=paynow",
        label: "Paynow",
        tab: "paynow",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=ecocash",
        label: "EcoCash",
        tab: "ecocash",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=exchange-rate",
        label: "ZiG rate",
        tab: "exchange-rate",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=journals",
        label: "Manual journals",
        tab: "journals",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=requisitions",
        label: "Requisitions",
        tab: "requisitions",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=payments",
        label: "Payments",
        tab: "payments",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=reports",
        label: "Reports & statements",
        tab: "reports",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=bank-recon",
        label: "Bank recon",
        tab: "bank-recon",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/staff/finance?tab=periods",
        label: "Periods",
        tab: "periods",
        exact: true,
        roles: ["admin", "finance"],
      },
    ],
  },
  {
    kind: "module",
    id: "crm",
    label: "CRM",
    href: "/staff/crm/credit",
    roles: ["admin", "sales", "finance"],
    children: [
      {
        href: "/staff/crm/credit",
        label: "Customer credit",
        roles: ["admin", "sales", "finance"],
      },
      {
        href: "/staff/crm/reviews",
        label: "Review moderation",
        roles: ["admin", "sales"],
      },
      {
        href: "/staff/crm/product-pages",
        label: "Product pages",
        roles: ["admin", "sales", "warehouse"],
      },
      {
        href: "/staff/crm/kits",
        label: "Kits",
        roles: ["admin", "sales", "warehouse"],
      },
    ],
  },
  {
    kind: "module",
    id: "logistics",
    label: "Logistics",
    href: "/staff/logistics",
    roles: ["admin", "warehouse", "sales", "dispatcher"],
    children: [
      {
        href: "/staff/logistics",
        label: "Jobs / pick",
        exact: true,
        roles: ["admin", "warehouse", "sales", "dispatcher"],
      },
      {
        href: "/staff/logistics/prep",
        label: "Sales prep",
        roles: ["admin", "warehouse", "sales", "dispatcher"],
      },
      {
        href: "/staff/logistics/tracking",
        label: "Live tracking",
        roles: ["admin", "warehouse", "dispatcher"],
      },
      {
        href: "/staff/logistics/panic",
        label: "Panic inbox",
        roles: ["admin", "warehouse", "dispatcher"],
      },
      {
        href: "/staff/logistics/balances",
        label: "Balances on account",
        roles: ["admin", "dispatcher"],
      },
      {
        href: "/staff/logistics/driver-cash",
        label: "Driver cash",
        roles: ["admin", "finance", "sales", "dispatcher"],
      },
    ],
  },
  {
    kind: "module",
    id: "fleet",
    label: "Fleet",
    href: "/staff/fleet",
    roles: ["admin", "warehouse", "dispatcher"],
    children: [
      {
        href: "/staff/fleet",
        label: "Company fleet",
        roles: ["admin", "warehouse", "dispatcher"],
      },
    ],
  },
  {
    kind: "module",
    id: "hr",
    label: "HR",
    href: "/staff/hr",
    roles: ["admin", "hr", "finance"],
    children: [
      { href: "/staff/hr", label: "HR desk", roles: ["admin", "hr"] },
      {
        href: "/staff/hr/payroll",
        label: "Payroll & payslips",
        roles: ["admin", "hr", "finance"],
      },
      {
        href: "/staff/hr?tab=organogram",
        label: "Organogram",
        roles: ["admin", "hr"],
      },
      {
        href: "/staff/hr?tab=onboarding",
        label: "Onboarding",
        roles: ["admin", "hr"],
      },
    ],
  },
  {
    kind: "module",
    id: "warranty",
    label: "Warranty",
    href: "/staff/warranty",
    roles: ["admin", "warehouse", "sales"],
    children: [
      {
        href: "/staff/warranty",
        label: "Warranty claims",
        roles: ["admin", "warehouse", "sales"],
      },
    ],
  },
  {
    kind: "module",
    id: "chat",
    label: "Chat",
    href: "/staff/chat",
    roles: ["admin", "sales", "warehouse"],
    children: [
      {
        href: "/staff/chat",
        label: "Customer chat",
        roles: ["admin", "sales", "warehouse"],
      },
    ],
  },
  {
    kind: "link",
    href: "/staff/intelligence",
    label: "AI Intelligence",
    roles: ["admin", "finance", "sales", "warehouse", "dispatcher", "hr"],
  },
  {
    kind: "module",
    id: "analytics",
    label: "Analytics",
    href: "/staff/analytics",
    roles: ["admin", "finance", "sales"],
    children: [
      {
        href: "/staff/analytics",
        label: "KPIs",
        exact: true,
        roles: ["admin", "finance", "sales"],
      },
      {
        href: "/staff/analytics/subscriptions",
        label: "Report subscriptions",
        roles: ["admin", "finance", "sales"],
      },
    ],
  },
  {
    kind: "module",
    id: "procurement",
    label: "Procurement",
    href: "/procurement",
    roles: ["admin", "warehouse", "finance"],
    children: [
      {
        href: "/procurement",
        label: "Overview",
        exact: true,
        roles: ["admin", "warehouse", "finance"],
      },
      {
        href: "/procurement/suppliers",
        label: "Preferred suppliers",
        exact: true,
        roles: ["admin", "warehouse", "finance"],
      },
      {
        href: "/procurement/orders/new",
        label: "New PO",
        exact: true,
        roles: ["admin", "warehouse", "finance"],
      },
      {
        href: "/procurement/grn",
        label: "GRN",
        exact: true,
        roles: ["admin", "warehouse", "finance"],
      },
      {
        href: "/procurement/approvals",
        label: "Approvals",
        exact: true,
        roles: ["admin", "finance"],
      },
      {
        href: "/procurement/blankets",
        label: "Blankets",
        exact: true,
        roles: ["admin", "warehouse", "finance"],
      },
      {
        href: "/procurement/rfqs",
        label: "RFQs (optional)",
        excludePathPrefix: "/procurement/rfqs/new",
        roles: ["admin", "warehouse", "finance"],
      },
      {
        href: "/procurement/rfqs/new",
        label: "New RFQ",
        exact: true,
        roles: ["admin", "warehouse", "finance"],
      },
    ],
  },
];

/** Flat leaf list (compat) — pathnames only, deduped. */
export const STAFF_NAV_ITEMS: StaffNavItem[] = (() => {
  const seen = new Set<string>();
  const items: StaffNavItem[] = [];
  for (const entry of STAFF_NAV_TREE) {
    if (entry.kind === "link") {
      const { kind: _k, ...item } = entry;
      items.push(item);
      continue;
    }
    for (const child of entry.children) {
      const q = child.href.indexOf("?");
      const pathname = q < 0 ? child.href : child.href.slice(0, q);
      if (seen.has(pathname)) continue;
      seen.add(pathname);
      items.push({
        href: pathname,
        label: child.label,
        exact: child.exact,
        roles: child.roles,
      });
    }
  }
  return items;
})();

/**
 * Module → required roles (same matrix as nav/gates).
 * Empty array = any staff. Prefer `STAFF_NAV_ITEMS` / `pathAccessFor` for UI.
 */
export const STAFF_MODULE_ROLES = {
  hub: [] as const satisfies readonly StaffRole[],
  /** Union of warehouse leaf roles (overview narrower; master-stock/insights wider). */
  warehouse: [
    "admin",
    "warehouse",
    "sales",
    "finance",
  ] as const satisfies readonly StaffRole[],
  finance: ["admin", "finance"] as const satisfies readonly StaffRole[],
  /** Union of CRM leaf roles (credit/reviews vs product-pages/kits). */
  crm: [
    "admin",
    "sales",
    "finance",
    "warehouse",
  ] as const satisfies readonly StaffRole[],
  logistics: [
    "admin",
    "warehouse",
    "sales",
    "dispatcher",
  ] as const satisfies readonly StaffRole[],
  liveMap: [
    "admin",
    "warehouse",
    "dispatcher",
  ] as const satisfies readonly StaffRole[],
  fleet: [
    "admin",
    "warehouse",
    "dispatcher",
  ] as const satisfies readonly StaffRole[],
  hr: ["admin", "hr"] as const satisfies readonly StaffRole[],
  procurement: [
    "admin",
    "warehouse",
    "finance",
  ] as const satisfies readonly StaffRole[],
  warranty: [
    "admin",
    "warehouse",
    "sales",
  ] as const satisfies readonly StaffRole[],
  chat: ["admin", "sales", "warehouse"] as const satisfies readonly StaffRole[],
  analytics: [
    "admin",
    "finance",
    "sales",
  ] as const satisfies readonly StaffRole[],
  crmCredit: [
    "admin",
    "sales",
    "finance",
  ] as const satisfies readonly StaffRole[],
  crmReviews: ["admin", "sales"] as const satisfies readonly StaffRole[],
  crmProductPages: [
    "admin",
    "sales",
    "warehouse",
  ] as const satisfies readonly StaffRole[],
  crmKits: [
    "admin",
    "sales",
    "warehouse",
  ] as const satisfies readonly StaffRole[],
} as const;

export type PathAccess =
  | { kind: "any" }
  | { kind: "roles"; roles: StaffRole[] }
  | { kind: "forbidden_page" };

/**
 * Most-specific module gate for a `/staff/*` path.
 * Unknown `/staff/*` paths require any staff (hub-level).
 */
export function pathAccessFor(pathname: string): PathAccess {
  const path = pathname.split("?")[0] || pathname;
  if (path === "/staff/forbidden") return { kind: "forbidden_page" };
  if (path === "/staff") return { kind: "any" };
  if (path.startsWith("/staff/overview/")) return { kind: "any" };
  if (path === "/staff/change-password") return { kind: "any" };
  if (path === "/staff/account" || path.startsWith("/staff/account/")) return { kind: "any" };
  if (path === "/staff/dashboard") {
    // The server also requires a POS manager (approver) for sales staff.
    return { kind: "roles", roles: ["admin", "finance", "sales"] };
  }
  if (path === "/staff/exceptions") {
    return { kind: "roles", roles: ["admin", "finance", "sales"] };
  }
  if (path === "/staff/restock") {
    return { kind: "roles", roles: ["admin", "finance", "warehouse", "sales"] };
  }
  if (path === "/staff/approvals") {
    return { kind: "roles", roles: ["admin", "finance", "sales", "dispatcher", "warehouse"] };
  }

  if (path.startsWith("/staff/warehouse/insights")) {
    return { kind: "roles", roles: ["admin", "warehouse", "finance"] };
  }
  // Match list_master_stock + STAFF_NAV_TREE (sales/finance may read the report).
  if (
    path === "/staff/warehouse/master-stock" ||
    path.startsWith("/staff/warehouse/master-stock/")
  ) {
    return { kind: "roles", roles: ["admin", "warehouse", "sales", "finance"] };
  }
  if (path.startsWith("/staff/warehouse")) {
    return { kind: "roles", roles: ["admin", "warehouse"] };
  }
  if (path.startsWith("/staff/finance")) {
    return { kind: "roles", roles: ["admin", "finance"] };
  }
  if (
    path === "/staff/crm/credit" ||
    path.startsWith("/staff/crm/credit/")
  ) {
    return { kind: "roles", roles: ["admin", "sales", "finance"] };
  }
  if (
    path === "/staff/crm/reviews" ||
    path.startsWith("/staff/crm/reviews/")
  ) {
    return { kind: "roles", roles: ["admin", "sales"] };
  }
  if (
    path === "/staff/logistics/driver-cash" ||
    path.startsWith("/staff/logistics/driver-cash/")
  ) {
    return { kind: "roles", roles: ["admin", "finance", "sales", "dispatcher"] };
  }
  if (
    path === "/staff/logistics/balances" ||
    path.startsWith("/staff/logistics/balances/")
  ) {
    return { kind: "roles", roles: ["admin", "dispatcher"] };
  }
  if (
    path === "/staff/crm/product-pages" ||
    path.startsWith("/staff/crm/product-pages/")
  ) {
    return { kind: "roles", roles: ["admin", "sales", "warehouse"] };
  }
  if (path === "/staff/crm/kits" || path.startsWith("/staff/crm/kits/")) {
    return { kind: "roles", roles: ["admin", "sales", "warehouse"] };
  }
  if (
    path === "/staff/logistics/tracking" ||
    path.startsWith("/staff/logistics/tracking/") ||
    path === "/staff/logistics/panic" ||
    path.startsWith("/staff/logistics/panic/")
  ) {
    return { kind: "roles", roles: ["admin", "warehouse", "dispatcher"] };
  }
  if (path === "/staff/logistics" || path.startsWith("/staff/logistics/")) {
    return {
      kind: "roles",
      roles: ["admin", "warehouse", "sales", "dispatcher"],
    };
  }
  if (path === "/staff/fleet" || path.startsWith("/staff/fleet/")) {
    return { kind: "roles", roles: ["admin", "warehouse", "dispatcher"] };
  }
  if (path === "/staff/hr/payroll" || path.startsWith("/staff/hr/payroll/")) {
    return { kind: "roles", roles: ["admin", "hr", "finance"] };
  }
  if (path.startsWith("/staff/hr")) {
    return { kind: "roles", roles: ["admin", "hr"] };
  }
  if (path.startsWith("/staff/warranty")) {
    return { kind: "roles", roles: ["admin", "warehouse", "sales"] };
  }
  if (path.startsWith("/staff/chat")) {
    return { kind: "roles", roles: ["admin", "sales", "warehouse"] };
  }
  if (path === "/staff/intelligence/settings") return { kind: "roles", roles: ["admin"] };
  if (path === "/staff/intelligence") return { kind: "roles", roles: ["admin", "finance", "sales", "warehouse", "dispatcher", "hr"] };
  if (path.startsWith("/staff/analytics")) {
    return { kind: "roles", roles: ["admin", "finance", "sales"] };
  }
  if (
    path === "/procurement/approvals" ||
    path.startsWith("/procurement/approvals/")
  ) {
    return { kind: "roles", roles: ["admin", "finance"] };
  }
  if (path === "/procurement" || path.startsWith("/procurement/")) {
    return { kind: "roles", roles: ["admin", "warehouse", "finance"] };
  }

  return { kind: "any" };
}

/** Alias for pathAccessFor role gates (plan / docs naming). */
export function requiredRolesForPath(
  pathname: string,
): StaffRole[] | "any" | null {
  const access = pathAccessFor(pathname);
  if (access.kind === "forbidden_page") return null;
  if (access.kind === "any") return "any";
  return access.roles;
}

export function rolesAllow(
  userRoles: StaffRole[],
  required: StaffRole[] | "any",
): boolean {
  if (required === "any") return true;
  if (userRoles.includes("admin")) return true;
  return required.some((r) => userRoles.includes(r));
}

/** Alias used by GPS discoverability / thin callers. */
export function hasAnyStaffRole(
  userRoles: readonly StaffRole[],
  required: readonly StaffRole[],
): boolean {
  if (required.length === 0) return true;
  return rolesAllow([...userRoles], [...required]);
}

/**
 * Organogram module id for a staff pathname (longest leaf / module href match).
 * Hub / account / change-password → null (not module-gated).
 */
export function moduleIdForPath(pathname: string): string | null {
  const path = pathname.split("?")[0] || pathname;
  let best: { id: string; len: number } | null = null;
  for (const entry of STAFF_NAV_TREE) {
    if (entry.kind !== "module") continue;
    for (const child of entry.children) {
      const leafPath = navHrefParts(child.href).pathname;
      if (path === leafPath || path.startsWith(`${leafPath}/`)) {
        if (!best || leafPath.length > best.len) {
          best = { id: entry.id, len: leafPath.length };
        }
      }
    }
    const modPath = navHrefParts(entry.href).pathname;
    if (path === modPath || path.startsWith(`${modPath}/`)) {
      if (!best || modPath.length > best.len) {
        best = { id: entry.id, len: modPath.length };
      }
    }
  }
  return best?.id ?? null;
}

/**
 * Role gate + organogram `module_access` (same rule as hub/sidebar).
 * Empty module_access → roles-only. Admins bypass module filter.
 */
export function canAccessPath(
  ctx: Pick<StaffContext, "isStaff" | "roles"> & Partial<Pick<StaffContext, "moduleAccess" | "isApprover">>,
  pathname: string,
): boolean {
  if (!ctx.isStaff) return false;
  const access = pathAccessFor(pathname);
  if (access.kind === "forbidden_page") return true;
  if (access.kind === "any") return true;
  if (!rolesAllow(ctx.roles, access.roles) || !approverAllows(ctx.roles, ctx.isApprover, pathname)) return false;

  if (ctx.roles.includes("admin")) return true;
  const allowed = (ctx.moduleAccess ?? [])
    .map((m) => m.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return true;
  const modId = moduleIdForPath(pathname);
  if (!modId) return true;
  return allowed.includes(modId.toLowerCase());
}

export function filterNavForRoles(roles: StaffRole[]): StaffNavItem[] {
  return STAFF_NAV_ITEMS.filter((item) => rolesAllow(roles, item.roles));
}

/**
 * When module default href is role-forbidden for this user (e.g. sales →
 * `/staff/warehouse` overview), point the module link at the first visible child
 * so sidebar/hub headers never deep-link into a forbidden overview.
 */
function moduleHrefForFilteredChildren(
  mod: StaffNavModule,
  children: StaffNavLeaf[],
  roles: StaffRole[],
): string {
  const access = pathAccessFor(navHrefParts(mod.href).pathname);
  if (access.kind === "any") return mod.href;
  if (access.kind === "roles" && rolesAllow(roles, access.roles)) {
    return mod.href;
  }
  return children[0]?.href ?? mod.href;
}

/** Role-filtered hierarchical nav for the staff sidebar / hub. */
export function filterNavTreeForRoles(roles: StaffRole[], isApprover?: boolean): StaffNavEntry[] {
  const out: StaffNavEntry[] = [];
  for (const entry of STAFF_NAV_TREE) {
    if (entry.kind === "link") {
      if (rolesAllow(roles, entry.roles) && approverAllows(roles, isApprover, entry.href)) out.push(entry);
      continue;
    }
    const children = entry.children.filter((c) => rolesAllow(roles, c.roles));
    if (children.length === 0) continue;
    out.push({
      ...entry,
      href: moduleHrefForFilteredChildren(entry, children, roles),
      children,
    });
  }
  return out;
}

/**
 * Apply organogram `module_access` on top of staff_roles filtering.
 * - Admins always see the role-filtered tree (bypass).
 * - Empty / null module_access → staff_roles-only fallback.
 * - Otherwise keep modules whose `id` is listed (links always kept if role-ok).
 */
export function filterNavTreeForModuleAccess(
  roles: StaffRole[],
  moduleAccess: string[] | null | undefined,
  isApprover?: boolean,
): StaffNavEntry[] {
  const roleFiltered = filterNavTreeForRoles(roles, isApprover);
  if (roles.includes("admin")) return roleFiltered;
  const allowed = (moduleAccess ?? []).map((m) => m.trim().toLowerCase()).filter(Boolean);
  if (allowed.length === 0) return roleFiltered;

  const out: StaffNavEntry[] = [];
  for (const entry of roleFiltered) {
    if (entry.kind === "link") {
      out.push(entry);
      continue;
    }
    if (allowed.includes(entry.id.toLowerCase())) {
      out.push(entry);
    }
  }
  return out;
}

function parseModuleAccess(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((v): v is string => typeof v === "string")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Pathname (+ optional tab) for a nav href that may include `?tab=`. */
export function navHrefParts(href: string): { pathname: string; tab: string | null } {
  const q = href.indexOf("?");
  if (q < 0) return { pathname: href, tab: null };
  const pathname = href.slice(0, q);
  const tab = new URLSearchParams(href.slice(q + 1)).get("tab");
  return { pathname, tab };
}

export function isStaffNavLeafActive(
  leaf: StaffNavLeaf,
  pathname: string,
  searchTab: string | null,
  moduleDefaultTab?: string,
): boolean {
  const { pathname: leafPath, tab: leafTab } = navHrefParts(leaf.href);
  const tabKey = leaf.tab ?? leafTab;

  if (
    leaf.excludePathPrefix &&
    (pathname === leaf.excludePathPrefix ||
      pathname.startsWith(`${leaf.excludePathPrefix}/`))
  ) {
    return false;
  }

  if (tabKey) {
    if (pathname !== leafPath) return false;
    const effective = searchTab ?? moduleDefaultTab ?? null;
    return effective === tabKey;
  }

  if (leaf.exact) return pathname === leafPath;

  return pathname === leafPath || pathname.startsWith(`${leafPath}/`);
}

export function isStaffNavModuleActive(
  mod: StaffNavModule,
  pathname: string,
  searchTab: string | null,
): boolean {
  // Nested module routes (e.g. /staff/finance/transactions/:id).
  if (
    mod.href !== "/staff" &&
    (pathname === mod.href || pathname.startsWith(`${mod.href}/`))
  ) {
    if (pathname.startsWith(`${mod.href}/`)) return true;
  }
  return mod.children.some((c) =>
    isStaffNavLeafActive(c, pathname, searchTab, mod.defaultTab),
  );
}

/** Default staff landing after sign-in (no `next` override). Till lives in android-pos. */
export function staffHomePath(_roles: readonly StaffRole[] = []): string {
  return "/staff";
}

export async function loadStaffContext(
  client: SupabaseClient,
): Promise<StorefrontResult<StaffContext | null>> {
  const { data, error } = await client.auth.getSession();
  if (error) return { ok: false, error: error.message };
  if (!data.session) return { ok: true, data: null };

  const userId = data.session.user.id;

  const [profileRes, rolesRes] = await Promise.all([
    client
      .from("profiles")
      .select("is_staff, must_change_password")
      .eq("id", userId)
      .maybeSingle(),
    client.from("staff_roles").select("role").eq("user_id", userId),
  ]);

  // Pre-migration: must_change_password column may be missing — retry is_staff only.
  let profile = profileRes.data as {
    is_staff?: boolean;
    must_change_password?: boolean;
  } | null;
  let profileError = profileRes.error;
  if (profileError?.message?.includes("must_change_password")) {
    const fallback = await client
      .from("profiles")
      .select("is_staff")
      .eq("id", userId)
      .maybeSingle();
    profileError = fallback.error;
    profile = fallback.data as { is_staff?: boolean } | null;
  }
  if (profileError) return { ok: false, error: profileError.message };
  if (rolesRes.error) return { ok: false, error: rolesRes.error.message };

  const roles = (rolesRes.data ?? []).map((row) => row.role as StaffRole);

  let moduleAccess: string[] | null = null;
  const [modRes, approverRes] = await Promise.all([client.rpc("my_module_access"), client.rpc("is_pos_approver")]);
  if (!modRes.error) {
    const parsed = parseModuleAccess(modRes.data);
    moduleAccess = parsed.length > 0 ? parsed : null;
  }

  return {
    ok: true,
    data: {
      userId,
      isStaff: Boolean(profile?.is_staff),
      roles,
      moduleAccess,
      mustChangePassword: Boolean(profile?.must_change_password),
      // A failed check leaves it unset (shown as before) rather than hiding pages from a real manager.
      isApprover: approverRes.error ? undefined : Boolean(approverRes.data),
    },
  };
}

/** Load `staff_roles` for the signed-in user (RLS: select own). */
export async function fetchMyStaffRoles(
  client: SupabaseClient,
): Promise<StorefrontResult<StaffRole[]>> {
  const ctx = await loadStaffContext(client);
  if (!ctx.ok) return ctx;
  if (!ctx.data) return { ok: false, error: "Not signed in" };
  return { ok: true, data: ctx.data.roles };
}

/** Thin wrapper around Postgres `has_staff_role` — prefer for gates; nav uses local roles. */
export async function rpcHasStaffRole(
  client: SupabaseClient,
  roles: readonly StaffRole[],
): Promise<StorefrontResult<boolean>> {
  const { data, error } = await client.rpc("has_staff_role", {
    roles: [...roles],
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: Boolean(data) };
}

export function staffLoginHref(returnPath: string): string {
  const next = returnPath.startsWith("/") ? returnPath : "/staff";
  return `/login?next=${encodeURIComponent(next)}`;
}

/** Web staff idle lock — parity with Android kiosk default (3 min). */
export const STAFF_IDLE_LOCK_MINUTES = 3;
export const STAFF_IDLE_LOCK_MS = STAFF_IDLE_LOCK_MINUTES * 60_000;

/**
 * Pre-auth staff identifier (emp# | email | phone) → GoTrue password.
 * Uses `resolve_staff_login_email` (anon, rate-limited, non-enumerating).
 * Same flow as Android management SignIn.
 */
export async function signInWithStaffIdentifier(
  client: SupabaseClient,
  identifier: string,
  password: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const id = identifier.trim();
  if (!id || !password) {
    return { ok: false, error: "Sign-in failed" };
  }
  const { data: email, error: resolveError } = await client.rpc(
    "resolve_staff_login_email",
    { p_identifier: id },
  );
  if (resolveError || typeof email !== "string" || !email.trim()) {
    // Non-enumerating UX — do not leak whether emp#/email exists.
    return { ok: false, error: "Sign-in failed" };
  }
  const { error } = await client.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) {
    return { ok: false, error: "Sign-in failed" };
  }
  return { ok: true };
}

/**
 * After password sign-in: staff land on management, not the storefront.
 * Honor `next` only for staff surfaces (`/staff`, `/procurement`).
 * When `mustChangePassword`, always `/staff/change-password` first.
 */
export function postLoginPath(
  isStaff: boolean,
  next: string | null | undefined,
  roles: readonly StaffRole[] = [],
  mustChangePassword = false,
): string {
  if (isStaff && mustChangePassword) {
    return "/staff/change-password";
  }
  const path = safeAuthNextPath(next);
  if (isStaff) {
    if (
      path &&
      (path === "/staff" ||
        path.startsWith("/staff/") ||
        path === "/procurement" ||
        path.startsWith("/procurement/"))
    ) {
      return path;
    }
    return staffHomePath(roles);
  }
  return path ?? "/account";
}

