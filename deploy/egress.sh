#!/bin/sh
# Firewall rules for what containers may reach, which compose cannot express. Run as root on the
# server, and again after every boot: deploy/egress.sh
# Only the gateway and Caddy are on a network with a way out. From there: HTTPS and DNS to public
# addresses. Not the provider's metadata service, not private networks, nothing else.
set -eu
chain=CODECITY-EGRESS
iptables -N "$chain" 2> /dev/null || iptables -F "$chain"
iptables -A "$chain" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
# Before the private networks, because that is where many providers have their DNS.
iptables -A "$chain" -p udp --dport 53 -j RETURN
iptables -A "$chain" -p tcp --dport 53 -j RETURN
for private in 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16; do
    iptables -A "$chain" -d "$private" -j REJECT
done
iptables -A "$chain" -p tcp --dport 443 -j RETURN
iptables -A "$chain" -j REJECT
# Docker sends forwarded packets through DOCKER-USER before its own rules.
iptables -C DOCKER-USER -i codecity0 ! -o codecity0 -j "$chain" 2> /dev/null ||
    iptables -I DOCKER-USER -i codecity0 ! -o codecity0 -j "$chain"
