#!/usr/bin/env node
import {
  main
} from "./chunk-T3K7F5NJ.mjs";
import "./chunk-7E3XU7BI.mjs";
import "./chunk-F44Z7YLF.mjs";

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
