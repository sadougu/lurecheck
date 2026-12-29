#!/usr/bin/env node
import {
  main
} from "./chunk-RWJIQO3Y.mjs";
import "./chunk-DRVH75NF.mjs";
import "./chunk-BZZW552M.mjs";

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
