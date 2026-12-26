#!/usr/bin/env node
import {
  main
} from "./chunk-ZTCLW2IG.mjs";
import "./chunk-3RDBTWXM.mjs";
import "./chunk-IKCPWPNF.mjs";

// src/bin.ts
main(process.argv.slice(2)).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    console.error(`lurecheck: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
);
