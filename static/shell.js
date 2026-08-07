const ROUTE_CONFIG = {
  "/": { canonicalPath: "/download", hash: "", view: "download" },
  "/download": { canonicalPath: "/download", hash: "", view: "download" },
  "/offline": { canonicalPath: "/library", hash: "", view: "library" },
  "/library": { canonicalPath: "/library", hash: "#libraryVault", view: "library" },
  "/editor": { canonicalPath: "/editor", hash: "#offlineEdit", view: "editor" },
  "/manage": { canonicalPath: "/upload", hash: "", view: "upload" },
  "/upload": { canonicalPath: "/upload", hash: "#uploadManager", view: "upload" },
  "/credentials": { canonicalPath: "/credentials", hash: "#credentialsPanel", view: "credentials" },
  "/settings": { canonicalPath: "/settings", hash: "#studioSettings", view: "settings" },
};

function normalizePath(pathname) {
  if (!pathname || pathname === "/") {
    return "/";
  }
  return pathname.replace(/\/+$/, "");
}

function currentRouteConfig() {
  const currentPath = normalizePath(window.location.pathname);
  return ROUTE_CONFIG[currentPath] || { canonicalPath: currentPath, hash: window.location.hash, view: "" };
}

function canonicalizeHref(link) {
  const url = new URL(link.href, window.location.origin);
  const route = ROUTE_CONFIG[normalizePath(url.pathname)];
  return {
    path: route ? route.canonicalPath : normalizePath(url.pathname),
    hash: url.hash,
  };
}

function syncLinkGroup(selector) {
  const links = Array.from(document.querySelectorAll(selector));
  if (links.length === 0) {
    return;
  }

  const route = currentRouteConfig();
  const currentPath = route.canonicalPath;
  const currentHash = window.location.hash || route.hash;

  links.forEach((link) => {
    link.classList.remove("active");
    link.removeAttribute("aria-current");
  });

  const samePathLinks = links.filter((link) => canonicalizeHref(link).path === currentPath);
  if (samePathLinks.length === 0) {
    return;
  }

  let activeLink = null;
  if (currentHash) {
    activeLink = samePathLinks.find((link) => canonicalizeHref(link).hash === currentHash) || null;
  }

  if (!activeLink) {
    activeLink = samePathLinks.find((link) => !canonicalizeHref(link).hash) || samePathLinks[0];
  }

  activeLink.classList.add("active");
  activeLink.setAttribute("aria-current", "page");
}

function applyFocusedView() {
  const route = currentRouteConfig();
  if (route.view) {
    document.body.dataset.focusView = route.view;
  }

  if (window.location.hash) {
    return;
  }

  if (!route.hash) {
    return;
  }

  const target = document.querySelector(route.hash);
  if (target) {
    requestAnimationFrame(() => {
      target.scrollIntoView({ behavior: "auto", block: "start" });
    });
  }
}

function syncShellNav() {
  syncLinkGroup(".sidebar-nav .sidebar-item");
  syncLinkGroup(".workspace-tabs .workspace-tab");
  applyFocusedView();
}

window.addEventListener("hashchange", syncShellNav);
document.addEventListener("DOMContentLoaded", syncShellNav);
