#!/usr/bin/env node
import {
  main
} from "./chunk-MS7QURPQ.mjs";
import "./chunk-FTH2YROJ.mjs";
import "./chunk-NVDS4P2T.mjs";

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
