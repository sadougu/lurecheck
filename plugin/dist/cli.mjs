#!/usr/bin/env node
import {
  main
} from "./chunk-UDICKU6E.mjs";
import "./chunk-6ELAEG63.mjs";
import "./chunk-KHXIOQPP.mjs";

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
