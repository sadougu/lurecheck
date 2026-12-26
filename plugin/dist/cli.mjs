#!/usr/bin/env node
import {
  main
} from "./chunk-AMS2YOVG.mjs";
import "./chunk-BUK7PJNJ.mjs";
import "./chunk-4PO3NQ55.mjs";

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
