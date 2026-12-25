import { resolve } from "node:path";
import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";
const config: NextConfig = {
  outputFileTracingRoot: resolve(process.cwd(), "../.."),
  transpilePackages: [
    "@x-intelligence/shared",
    "@x-intelligence/x",
    "@x-intelligence/classifier",
  ],
};
export default withWorkflow(config);
