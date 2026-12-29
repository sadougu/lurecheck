#!/usr/bin/env node
import {
  main
} from "./chunk-ZZB75GXJ.mjs";
import "./chunk-HW4FXN2L.mjs";
import "./chunk-54GF7EBV.mjs";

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
