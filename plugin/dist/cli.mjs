#!/usr/bin/env node
import {
  main
} from "./chunk-SCWN7LYH.mjs";
import "./chunk-TLYDJVM4.mjs";
import "./chunk-PQ6NSCX4.mjs";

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
