#!/usr/bin/env node
import {
  main
} from "./chunk-EM3ST6JR.mjs";
import "./chunk-EZUT4BEY.mjs";
import "./chunk-RHYNZYFI.mjs";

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
