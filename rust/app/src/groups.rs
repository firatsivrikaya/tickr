//! Drawings of a symbol put together in groups, which may hold other groups.

use crate::store::{Store, groups_key};
use std::collections::{BTreeMap, HashSet};
use tickr_base::json::Json;
use tickr_base::object;
use tickr_chart::drawing::new_id;

#[derive(Clone, Debug, PartialEq)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub parent: Option<String>,
}

/// Kept beside the drawings, as something that knows nothing of groups may write those anew.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Groups {
    pub groups: Vec<Group>,
    /// Which group each drawing is in.
    pub members: BTreeMap<String, String>,
}

/// A row of the tree. Drawings are named by their place in the list that was given.
#[derive(Clone, Debug, PartialEq)]
pub enum Row {
    Group { depth: usize, id: String, drawings: Vec<usize>, is_folded: bool },
    Drawing { depth: usize, index: usize },
}

/// Whole groups, and drawings beside them.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Picked {
    pub groups: Vec<String>,
    pub drawings: Vec<String>,
}

enum Item {
    Node(usize),
    Drawing(usize),
}

struct Node<'a> {
    group: &'a Group,
    items: Vec<Item>,
    drawings: Vec<usize>,
}

struct Tree<'a> {
    held: &'a Groups,
    top: Vec<Item>,
    nodes: Vec<Node<'a>>,
}

impl<'a> Tree<'a> {
    fn node(&mut self, id: Option<&String>) -> Option<usize> {
        let group = self.held.group(id?)?;
        if let Some(known) = self.nodes.iter().position(|n| n.group.id == group.id) {
            return Some(known);
        }
        self.nodes.push(Node { group, items: Vec::new(), drawings: Vec::new() });
        let own = self.nodes.len() - 1;
        self.home(group.parent.as_ref()).push(Item::Node(own));
        Some(own)
    }

    fn home(&mut self, id: Option<&String>) -> &mut Vec<Item> {
        match self.node(id) {
            Some(node) => &mut self.nodes[node].items,
            None => &mut self.top,
        }
    }

    fn list(&self, items: &[Item], depth: usize, folded: &HashSet<String>, out: &mut Vec<Row>) {
        for item in items {
            match item {
                Item::Drawing(index) => out.push(Row::Drawing { depth, index: *index }),
                Item::Node(node) => {
                    let Node { group, items, drawings } = &self.nodes[*node];
                    let is_folded = folded.contains(&group.id);
                    out.push(Row::Group { depth, id: group.id.clone(), drawings: drawings.clone(), is_folded });
                    if !is_folded {
                        self.list(items, depth + 1, folded, out);
                    }
                }
            }
        }
    }
}

impl Groups {
    pub fn read(v: &Json) -> Groups {
        let words = |v: &Json| v.text().filter(|t| !t.is_empty()).map(str::to_string);
        let mut groups: Vec<Group> = Vec::new();
        for g in v.get("groups").list() {
            if let (Some(id), Some(name)) = (words(g.get("id")), words(g.get("name"))) {
                let group = Group { id, name, parent: words(g.get("parent")) };
                match groups.iter_mut().find(|own| own.id == group.id) {
                    Some(own) => *own = group,
                    None => groups.push(group),
                }
            }
        }
        // One whose parents lead back to it, or to none there is, goes to the top.
        let mut order: Vec<usize> = (0..groups.len()).collect();
        order.sort_by(|a, b| groups[*a].id.cmp(&groups[*b].id));
        for first in order {
            let mut seen = Vec::new();
            let mut at = Some(first);
            while let Some(own) = at {
                seen.push(own);
                let up = groups[own].parent.as_ref().and_then(|p| groups.iter().position(|g| g.id == *p));
                at = up.filter(|up| !seen.contains(up));
                if at.is_none() {
                    groups[own].parent = None;
                }
            }
        }
        let known = |g: &String| groups.iter().any(|own| own.id == *g);
        let members = v.get("members").entries().iter();
        let members = members.filter_map(|(id, g)| Some((id.clone(), words(g).filter(known)?))).collect();
        Groups { groups, members }
    }

    pub fn json(&self) -> Json {
        let group = |g: &Group| {
            let mut out = object! { "id" => g.id.as_str(), "name" => g.name.as_str() };
            if let Some(parent) = &g.parent {
                out.set("parent", parent.as_str());
            }
            out
        };
        let members = self.members.iter().map(|(id, g)| (id.clone(), g.as_str().into())).collect();
        object! { "groups" => self.groups.iter().map(group).collect::<Vec<Json>>(), "members" => Json::Object(members) }
    }

    pub fn load(store: &Store, symbol: &str) -> Groups {
        Groups::read(&store.read(&groups_key(symbol)))
    }

    pub fn save(&self, store: &Store, symbol: &str) {
        store.write(&groups_key(symbol), &self.json());
    }

    pub fn group(&self, id: &str) -> Option<&Group> {
        self.groups.iter().find(|g| g.id == id)
    }

    /// Whether a group is another or somewhere in it.
    pub fn is_within(&self, id: Option<&String>, other: &str) -> bool {
        let up = |id: &&String| self.group(id).and_then(|g| g.parent.as_ref());
        std::iter::successors(id, up).any(|own| own == other)
    }

    pub fn rows(&self, drawings: &[&str], folded: &HashSet<String>) -> Vec<Row> {
        let mut tree = Tree { held: self, top: Vec::new(), nodes: Vec::new() };
        for (index, id) in drawings.iter().enumerate() {
            let home = self.members.get(*id);
            tree.home(home).push(Item::Drawing(index));
            let mut at = tree.node(home);
            while let Some(node) = at {
                tree.nodes[node].drawings.push(index);
                at = tree.node(tree.nodes[node].group.parent.as_ref());
            }
        }
        let mut out = Vec::new();
        tree.list(&tree.top, 0, folded, &mut out);
        out
    }

    /// Takes a group for all of its drawings.
    pub fn picked(&self, drawings: &[&str], ids: &HashSet<String>) -> Picked {
        let whole: Vec<String> = self
            .rows(drawings, &HashSet::new())
            .into_iter()
            .filter_map(|row| match row {
                Row::Group { id, drawings: own, .. } => own.iter().all(|d| ids.contains(drawings[*d])).then_some(id),
                Row::Drawing { .. } => None,
            })
            .collect();
        let is_inside =
            |id: Option<&String>, except: &str| whole.iter().any(|other| other != except && self.is_within(id, other));
        let loose = drawings.iter().filter(|d| ids.contains(**d) && !is_inside(self.members.get(**d), ""));
        Picked {
            drawings: loose.map(|d| d.to_string()).collect(),
            groups: whole.iter().filter(|id| !is_inside(Some(id), id)).cloned().collect(),
        }
    }

    pub fn move_to(&mut self, items: &Picked, to: Option<&String>) {
        let moved: Vec<&String> = items.groups.iter().filter(|id| !self.is_within(to, id)).collect();
        for id in &items.drawings {
            match to {
                Some(to) => self.members.insert(id.clone(), to.clone()),
                None => self.members.remove(id),
            };
        }
        for group in self.groups.iter_mut().filter(|g| moved.contains(&&g.id)) {
            group.parent = to.cloned();
        }
    }

    /// Puts things in a group of their own, inside the one they were all in. `existing` are the drawings there are.
    pub fn group_up(&mut self, items: &Picked, name: &str, existing: &HashSet<String>) -> String {
        let homes = items.groups.iter().map(|id| self.group(id).and_then(|g| g.parent.clone()));
        let homes: HashSet<Option<String>> =
            homes.chain(items.drawings.iter().map(|id| self.members.get(id).cloned())).collect();
        let parent = if homes.len() == 1 { homes.into_iter().next().flatten() } else { None };
        let id = new_id();
        self.groups.push(Group { id: id.clone(), name: name.to_string(), parent });
        self.members.retain(|id, _| existing.contains(id));
        self.move_to(items, Some(&id));
        id
    }

    pub fn ungroup(&mut self, id: &str) {
        let parent = self.group(id).and_then(|g| g.parent.clone());
        let inside = Picked {
            groups: self.groups.iter().filter(|g| g.parent.as_deref() == Some(id)).map(|g| g.id.clone()).collect(),
            drawings: self.members.iter().filter(|(_, g)| *g == id).map(|(d, _)| d.clone()).collect(),
        };
        self.move_to(&inside, parent.as_ref());
        self.groups.retain(|g| g.id != id);
    }

    pub fn rename(&mut self, id: &str, name: &str) {
        self.groups.iter_mut().filter(|g| g.id == id).for_each(|g| g.name = name.to_string());
    }

    pub fn free_name(&self) -> String {
        let names = (1..).map(|n| format!("Group {n}"));
        names.into_iter().find(|name| !self.groups.iter().any(|g| g.name == *name)).unwrap_or_default()
    }
}
