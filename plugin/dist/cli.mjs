#!/usr/bin/env node
import {
  main
} from "./chunk-S6MK4LZC.mjs";
import "./chunk-OC2DUNCB.mjs";
import "./chunk-QTDX23C3.mjs";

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
