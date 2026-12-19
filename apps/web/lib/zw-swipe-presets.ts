import type { CardTerminalConfig } from "@/lib/pos/types";

export type ZwSwipePreset = {
  id: string;
  label: string;
  acquirerName: string;
  adapterKey: "zw_paired_terminal_v1" | "android_intent_v1";
  terminalModel: string;
  supportedSchemes: string;
  connectionMode: string;
  config: CardTerminalConfig;
};

/**
 * Presets for portable and SmartPOS card swipe machines used across Zimbabwe.
 * Standalone bank terminals (Verifone / Ingenico / PAX) use `zw_paired_terminal_v1`
 * with hardware-signed RRN + Auth Code verification on the paired driver phone;
 * bank Android SmartPOS terminals with an app-to-app ECR intent use `android_intent_v1`.
 */
export const ZW_SWIPE_PRESETS: ZwSwipePreset[] = [
  {
    id: "zimswitch-standalone",
    label: "ZimSwitch / Bank Standalone Swipe (Bluetooth or 4G)",
    acquirerName: "ZimSwitch",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "Verifone V240m / Ingenico Move 2500 / PAX A910",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "Verifone V240m / Ingenico Move 2500",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
  {
    id: "cbz-zw",
    label: "CBZ Bank (ZimSwitch / Visa / Mastercard)",
    acquirerName: "CBZ Bank",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "Verifone VX675 / V240m / PAX A920",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "Verifone V240m",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
  {
    id: "stanbic-zw",
    label: "Stanbic Bank Zimbabwe (ZimSwitch / Visa / Mastercard)",
    acquirerName: "Stanbic Bank Zimbabwe",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "Ingenico Move 2500 / PAX A920",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "Ingenico Move 2500",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
  {
    id: "steward-zw",
    label: "Steward Bank (ZimSwitch / EcoCash / Visa)",
    acquirerName: "Steward Bank",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "PAX A910 / Sunmi P2",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "PAX A910",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
  {
    id: "fbc-zw",
    label: "FBC Bank (ZimSwitch / Mastercard / Visa)",
    acquirerName: "FBC Bank",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "Verifone V240m / PAX A920",
    supportedSchemes: "ZimSwitch,Mastercard,Visa",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "Verifone V240m",
      supported_schemes: "ZimSwitch,Mastercard,Visa",
    },
  },
  {
    id: "nedbank-zw",
    label: "Nedbank Zimbabwe (ZimSwitch / Visa / Mastercard)",
    acquirerName: "Nedbank Zimbabwe",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "Ingenico Move 2500",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "Ingenico Move 2500",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
  {
    id: "ecobank-zw",
    label: "Ecobank Zimbabwe (ZimSwitch / Visa / Mastercard)",
    acquirerName: "Ecobank Zimbabwe",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "Newland N910 / PAX A920",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "Newland N910",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
  {
    id: "zb-zw",
    label: "ZB Bank (ZimSwitch / Visa)",
    acquirerName: "ZB Bank",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "Verifone V240m / PAX A910",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "PAX A910",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
  {
    id: "bancabc-zw",
    label: "BancABC Zimbabwe (ZimSwitch / Visa / Mastercard)",
    acquirerName: "BancABC Zimbabwe",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "Ingenico Move 2500",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "Ingenico Move 2500",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
  {
    id: "nmb-zw",
    label: "NMB Bank Zimbabwe (ZimSwitch / Visa / Mastercard)",
    acquirerName: "NMB Bank",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "PAX A920",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "PAX A920",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
  {
    id: "posb-zw",
    label: "POSB Zimbabwe (ZimSwitch / Mastercard)",
    acquirerName: "POSB",
    adapterKey: "zw_paired_terminal_v1",
    terminalModel: "Newland N910 / PAX A910",
    supportedSchemes: "ZimSwitch,Mastercard,Visa",
    connectionMode: "bluetooth_or_standalone",
    config: {
      connection_mode: "bluetooth_or_standalone",
      terminal_model: "Newland N910",
      supported_schemes: "ZimSwitch,Mastercard,Visa",
    },
  },
  {
    id: "smartpos-intent",
    label: "Android SmartPOS App-to-App (PAX / Sunmi / Newland Intent)",
    acquirerName: "ZimSwitch SmartPOS",
    adapterKey: "android_intent_v1",
    terminalModel: "PAX A920 / Sunmi P2 / Newland N910",
    supportedSchemes: "ZimSwitch,Visa,Mastercard",
    connectionMode: "android_intent",
    config: {
      package_name: "",
      purchase_action: "",
      connection_mode: "android_intent",
      supported_schemes: "ZimSwitch,Visa,Mastercard",
    },
  },
];
