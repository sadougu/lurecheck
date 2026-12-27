#!/usr/bin/env node
import {
  main
} from "./chunk-IWA6WZSY.mjs";
import "./chunk-TXMPJQWG.mjs";
import "./chunk-EJLN76H4.mjs";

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
