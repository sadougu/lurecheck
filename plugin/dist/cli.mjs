#!/usr/bin/env node
import {
  main
} from "./chunk-IWQ7OHMC.mjs";
import "./chunk-XDQDC2GX.mjs";
import "./chunk-UCFLF2BO.mjs";
import "./chunk-BEJTBW75.mjs";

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
