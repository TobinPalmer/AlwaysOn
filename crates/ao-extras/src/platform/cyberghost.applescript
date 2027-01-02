-- Only operate on explicit connection controls belonging to CyberGhost.
on run argv
    set intent to item 1 of argv
    tell application "System Events"
        set client to first application process whose bundle identifier is "com.cyberghostsrl.cyberghostmac"
        tell client
            set candidates to {}
            try
                repeat with mb in menu bars
                    repeat with mi in menu bar items of mb
                        if exists menu 1 of mi then set candidates to candidates & (menu items of menu 1 of mi)
                    end repeat
                end repeat
            end try
            if exists window 1 then set candidates to candidates & (entire contents of window 1)
            repeat with controlItem in candidates
                set labelText to ""
                try
                    if role of controlItem is in {"AXButton", "AXMenuItem", "AXCheckBox", "AXSwitch"} then
                        set labelText to name of controlItem
                        if labelText is missing value or labelText is "" then set labelText to description of controlItem
                    end if
                end try
                if labelText is in {"Connect", "Connect VPN", "Quick Connect", "Connect to VPN", "Disconnect", "Disconnect VPN"} then
                    set isOn to labelText starts with "Disconnect"
                    if intent is "status" or (intent is "start") is isOn then
                        if isOn then return "Connected"
                        return "Disconnected"
                    end if
                    if enabled of controlItem then
                        perform action "AXPress" of controlItem
                        return "Requested"
                    end if
                end if
            end repeat
        end tell
    end tell
    return "Unknown"
end run
