#!/usr/bin/env node
import {
  main
} from "./chunk-AY4Z3IOZ.mjs";
import "./chunk-EKOKBNX2.mjs";
import "./chunk-W3SBCKXK.mjs";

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
