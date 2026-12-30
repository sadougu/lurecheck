#!/usr/bin/env node
import {
  main
} from "./chunk-IDGU45SV.mjs";
import "./chunk-GUYN5YTD.mjs";
import "./chunk-UVDOMZMY.mjs";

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
