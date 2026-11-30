// Supprime les types générés par `next dev` (.next/dev/types). Ils sont inclus par tsconfig.json
// mais ne sont régénérés que par `next dev` : après la suppression d'une page, ils la référencent
// encore et font échouer `tsc`. `next dev` les recrée à son prochain lancement.
// Appelé par `node` directement, dans le script npm `typecheck` comme dans le hook pre-push
// (jamais npm/npx dans un hook : BUG-001).
import { rmSync } from "node:fs";

rmSync(".next/dev/types", { recursive: true, force: true });
