#!/usr/bin/env node
import {
  main
} from "./chunk-MLPP62VH.mjs";
import "./chunk-2L5YTSNA.mjs";
import "./chunk-VXEX32UC.mjs";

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
