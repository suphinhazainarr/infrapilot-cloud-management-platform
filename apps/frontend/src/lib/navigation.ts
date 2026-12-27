import { Activity, Cpu, Database, LayoutDashboard, Settings, Users } from "lucide-react";

export const overview = {
  path: "/",
  title: "Overview",
  group: "Workspace",
  icon: LayoutDashboard,
};

export const inventories = [
  {
    path: "/ec2",
    title: "EC2 Instances",
    group: "Workspace",
    icon: Cpu,
    description: "View the compute instances assigned to you and check their current state.",
    service: "ec2",
  },
  {
    path: "/rds",
    title: "RDS Databases",
    group: "Workspace",
    icon: Database,
    description: "Review the status and configuration of your relational databases.",
    service: "rds",
  },
] as const;

export const activity = {
  path: "/activity",
  title: "Activity Logs",
  group: "Workspace",
  icon: Activity,
};

export const placeholders = [
  {
    path: "/users",
    title: "User Access",
    group: "Administration",
    icon: Users,
    description: "Review who can access resources and which actions they can perform.",
    unavailable: "User permissions cannot be viewed or changed in demo mode.",
  },
  {
    path: "/settings",
    title: "Settings",
    group: "Administration",
    icon: Settings,
    description: "Configure preferences for your InfraPilot workspace.",
    unavailable: "Workspace preferences cannot be changed or saved in this demo.",
  },
];

export const navigation = [overview, ...inventories, activity, ...placeholders];
