#!/usr/bin/env node
import {
  main
} from "./chunk-BLJIAJZF.mjs";
import "./chunk-6L3RUXA5.mjs";
import "./chunk-XKNSFYDJ.mjs";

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
