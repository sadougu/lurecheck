#!/usr/bin/env node
import {
  main
} from "./chunk-ZDVDI55T.mjs";
import "./chunk-LT4K2KY3.mjs";
import "./chunk-LSP6AFDD.mjs";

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
