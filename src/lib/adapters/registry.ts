import type { AdapterName } from "@/lib/types";
import type { Adapter } from "@/lib/adapters/types";
import { ManualAdapter } from "@/lib/adapters/manual";
import { NewApiAdapter } from "@/lib/adapters/newapi";
import { OpenCodeGoAdapter } from "@/lib/adapters/opencodego";
import { GlmCodingAdapter } from "@/lib/adapters/glmcoding";
import { Sub2ApiAdapter } from "@/lib/adapters/sub2api";
import { DeepSeekAdapter } from "@/lib/adapters/deepseek";

export function getAdapter(name: AdapterName): Adapter {
  if (name === "newapi" || name === "oneapi") return new NewApiAdapter();
  if (name === "opencodego") return new OpenCodeGoAdapter();
  if (name === "glmcoding") return new GlmCodingAdapter();
  if (name === "sub2api") return new Sub2ApiAdapter();
  if (name === "deepseek") return new DeepSeekAdapter();
  return new ManualAdapter();
}
