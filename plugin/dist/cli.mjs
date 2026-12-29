#!/usr/bin/env node
import {
  main
} from "./chunk-Z75SIWMT.mjs";
import "./chunk-XSID4JI3.mjs";
import "./chunk-IAAYZUEF.mjs";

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
