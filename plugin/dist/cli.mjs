#!/usr/bin/env node
import {
  main
} from "./chunk-U3DM3V4V.mjs";
import "./chunk-TQCBWOKF.mjs";
import "./chunk-OOASKUQE.mjs";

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
