#!/usr/bin/env node
import {
  main
} from "./chunk-YHXZJ2N3.mjs";
import "./chunk-3LWTYHAB.mjs";
import "./chunk-AKGVYGBS.mjs";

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
