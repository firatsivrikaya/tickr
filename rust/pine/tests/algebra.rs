use tickr_base::json::Json;
use tickr_pine::algebra::{Grid, median, mode};

fn grid(v: &Json) -> Grid {
    let n = |k: usize| v.at(k).number().unwrap() as usize;
    Grid::new(n(0), n(1), v.at(2).list().iter().map(|x| x.number().unwrap()).collect())
}

fn written(g: Option<Grid>) -> Json {
    g.map_or(Json::Null, |g| Json::List(vec![(g.rows as f64).into(), (g.columns as f64).into(), g.items.into()]))
}

fn same(a: &Json, b: &Json) -> bool {
    match (a, b) {
        (Json::Number(a), Json::Number(b)) => (a - b).abs() <= 1e-8 * b.abs().max(1.0),
        (Json::List(a), Json::List(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b)),
        _ => a == b,
    }
}

#[test]
fn matrices_are_worked_out_as_today() {
    let rows = Json::parse(include_str!("algebra.json")).unwrap();
    let mut wrong = Vec::new();
    for row in rows.list() {
        let (want, asked) = row.list().split_last().unwrap();
        let m = grid(&asked[1]);
        let got: Json = match asked[0].text().unwrap() {
            "rank" => (m.eliminated().1 as f64).into(),
            "det" => m.eliminated().0.into(),
            "inv" => written(m.inverse()),
            "pinv" => written(m.pseudo_inverse()),
            "transpose" => written(Some(m.transposed())),
            "median" => median(&m.items).into(),
            "mode" => mode(&m.items).into(),
            "is_symmetric" => m.is_symmetric(1.0).into(),
            "is_antisymmetric" => m.is_symmetric(-1.0).into(),
            "kron" => written(Some(m.kronecker(&grid(&asked[2])))),
            "mult" => written(m.times(&grid(&asked[2]))),
            "eigenvalues" => m.eigen().0.into(),
            "eigenvectors" => written(Some(m.eigen().1)),
            other => panic!("no such question: {other}"),
        };
        if !same(&got, want) {
            wrong.push(format!("{}\n  got  {got}\n  want {want}", Json::List(asked.to_vec())));
        }
    }
    assert!(rows.list().len() > 300);
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong[..wrong.len().min(8)].join("\n"));
}
