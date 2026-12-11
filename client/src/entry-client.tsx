import { trpc } from "@/lib/trpc";
import { HydrationBoundary, QueryClient, QueryClientProvider, type DehydratedState } from "@tanstack/react-query";
import { httpBatchLink } from "@trpc/client";
import { hydrateRoot } from "react-dom/client";
import superjson from "superjson";
import { Router } from "wouter";
import App from "./App";
import "./index.css";

declare global { interface Window { __RQ_STATE__?: unknown } }

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });

const client = trpc.createClient({
  links: [httpBatchLink({ url: "/api/trpc", transformer: superjson, fetch(input, init) { return globalThis.fetch(input, { ...(init ?? {}), credentials: "include" }); } })],
});

const root = document.getElementById("root")!;
const state = window.__RQ_STATE__ ? superjson.deserialize(window.__RQ_STATE__ as any) as DehydratedState : undefined;
// Wouter's server snapshot is also used by the first hydration render. Without
// ssrSearch, URL-derived filters initially become empty and mismatch the HTML.
const initialPath = window.location.pathname;
const initialSearch = window.location.search.slice(1);
hydrateRoot(root, <trpc.Provider client={client} queryClient={queryClient}><QueryClientProvider client={queryClient}><HydrationBoundary state={state}><Router ssrPath={initialPath} ssrSearch={initialSearch}><App /></Router></HydrationBoundary></QueryClientProvider></trpc.Provider>);
