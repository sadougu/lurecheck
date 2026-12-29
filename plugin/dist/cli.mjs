#!/usr/bin/env node
import {
  main
} from "./chunk-67TBWS2B.mjs";
import "./chunk-DWHJW36T.mjs";
import "./chunk-A546U5MH.mjs";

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
