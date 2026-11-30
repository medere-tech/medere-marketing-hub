import { requireSession } from "@/lib/auth/require";

/**
 * Zone protégée. Le layout appelle la garde pour l'habillage commun, mais **ne protège rien à
 * lui seul** : chaque page appelle aussi `requireSession` (un layout ne se ré-exécute pas à la
 * navigation et n'empêche pas ses segments de s'exécuter, voir
 * `node_modules/next/dist/docs/01-app/02-guides/authentication.md`, « Layouts and auth checks »).
 * Les deux appels partagent une seule résolution par requête (`React.cache`).
 */
export default async function ProtectedLayout({ children }: LayoutProps<"/">) {
  await requireSession();
  return <>{children}</>;
}
